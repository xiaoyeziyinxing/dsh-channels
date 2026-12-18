/**
 * lib/douyin-dm-scheduler.js —— 抖音私信调度器（2026-12-14）
 *
 * 每 douyinDm.pollMinutes 分钟跑一轮：
 *   读主人会话最后一条 → 若我还没回 → AI 回合 → 发出去 → 写 V2（work/shallow, source=douyin-dm）
 *
 * 只认主人会话（douyinDm.peer，默认四叶草），别人的会话一律不读不回。
 * 开关：channels.json 的 douyinDm.enabled（默认 false —— 没启用前一个请求都不发）。
 *
 * 本文件不用 && / || / ??。
 */
import { pollOnce, sendToPeer, sendEmoji } from './douyin-dm.js';
// 2026-12-14：视频卡片 → 抓直链下载 → video2agent 读字幕（硬字幕 OCR）。
import { fetchVideoFile, ingestAndDigest, digestToText } from './douyin-video.js';
import { findSticker, listStickers, saveStickerFromUrl, stickerStats } from './sticker-library.js';
import { readChannels } from './store.js';
import { createMemoryV2Link } from './memory-v2-link.js';

const DEFAULTS = {
  enabled: false,
  peer: '四叶草',
  port: 9227,
  pollMinutes: 3,
  maxReplyChars: 120,
};

function defaultLog() {}

/** 读配置：只认 DEFAULTS 里有的键（channels.json 里没有的键会被忽略，这是既有约定）。 */
function readDmConfig() {
  const out = { ...DEFAULTS };
  try {
    const cfg = readChannels();
    const raw = cfg && cfg.douyinDm && typeof cfg.douyinDm === 'object' ? cfg.douyinDm : {};
    if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
    if (typeof raw.peer === 'string' && raw.peer.trim() !== '') out.peer = raw.peer.trim();
    const port = Number(raw.port);
    if (Number.isFinite(port) && port > 0) out.port = Math.round(port);
    const pm = Number(raw.pollMinutes);
    if (Number.isFinite(pm) && pm >= 1) out.pollMinutes = Math.round(pm);
    const mr = Number(raw.maxReplyChars);
    if (Number.isFinite(mr) && mr >= 20) out.maxReplyChars = Math.round(mr);
  } catch (e) {}
  return out;
}

let singleton = null;

/**
 * @param {object} deps
 * @param {function} deps.aiRound  (prompt: string) => Promise<string> —— 复用 behavior-runtime 的 AI 回合
 * @param {function} deps.log
 */
export function createDouyinDmScheduler(deps) {
  const d = deps && typeof deps === 'object' ? deps : {};
  const note = typeof d.log === 'function' ? d.log : defaultLog;
  const aiRound = typeof d.aiRound === 'function' ? d.aiRound : null;
  const memoryV2 = createMemoryV2Link({ config: readChannels(), log: note });

  let timer = null;
  let ticking = false;
  let lastReplyAt = 0;
  let lastError = '';
  // 2026-12-19：失败退避——同一条收信发送失败后别再每轮唤醒 AI 会话（否则会话空转）。
  let failKey = '';
  let failUntil = 0;
  let failCount = 0;
  let pendingKey = '';

  /** 记一条私信到 V2（每次都写，不管对方是谁；只写主人会话因为我们只处理主人）。 */
  async function remember(peer, inbound, outbound) {
    if (memoryV2.enabled !== true) return false;
    try {
      const loaded = await memoryV2.rawV2();
      if (!loaded || !loaded.instance) return false;
      const text = ('抖音私信聊天 · ' + peer + ' 说：「' + String(inbound).slice(0, 120) + '」；我回：「' + String(outbound).slice(0, 160) + '」').slice(0, 320);
      await Promise.resolve(loaded.instance.write({
        domain: 'work',
        tier: 'shallow',
        text,
        source: 'douyin-dm',
        contentKind: 'chat',
        sessionId: 'douyin-dm-' + peer,
      }));
      return true;
    } catch (e) { return false; }
  }

  /** 一轮。 */
  async function tick() {
    if (ticking) return { ok: true, skipped: 'busy' };
    const cfg = readDmConfig();
    if (cfg.enabled !== true) return { ok: true, skipped: 'disabled' };
    ticking = true;
    try {
      pendingKey = '';
      const polled = await pollOnce({ port: cfg.port, peer: cfg.peer });
      if (polled.needReply !== true) {
        // 心跳：让"跑过一轮"可见（否则 skipped 时一条日志都没有，没法判断它活着）。
        note('[抖音私信] 本轮无新消息（' + String(polled.skipped || 'nothing') + '）');
        return { ok: true, skipped: polled.skipped || 'nothing' };
      }
      // 2026-12-14：聊天里看到新表情/新图就自己存进表情库（主人授权「看到新的就自己添加」）。
      // 只存对方发的（fromMe=false），只存带图的，同一轮最多 2 个，纯图片消息才算。
      try {
        const pics = (Array.isArray(polled.tail) ? polled.tail : []).filter((m) => m && m.fromMe !== true && m.imgSrc && String(m.imgSrc).indexOf('http') === 0);
        const seen = new Set(listStickers().map((x) => x.tag));
        let added = 0;
        for (const pic of pics) {
          if (added >= 2) break;
          const st = stickerStats();
          if (st.count >= (cfg.maxStickers === undefined ? 200 : cfg.maxStickers)) break;
          const tag = '收到@聊天里收的表情' + (st.maxI + 1);
          if (seen.has(tag)) continue;
          const saved = await saveStickerFromUrl(pic.imgSrc, tag, { kind: 'pic' });
          if (saved.ok === true && saved.why === 'added') {
            added += 1;
            note('[抖音私信] 收进表情库：' + tag + '（#' + saved.item.i + '）');
          }
        }
      } catch (e) { /* 存不下不影响回复 */ }
      const inbound = String(polled.text === undefined ? '' : polled.text).trim();
      if (inbound === '') return { ok: true, skipped: 'empty-inbound' };
      pendingKey = cfg.peer + '|' + inbound.slice(0, 120);
      { // 退避：同一条还没回 + 刚失败过 → 跳过本轮，别再点会话（指数递增，成功后清零）
        if (pendingKey === failKey) {
          if (Date.now() < failUntil) return { ok: true, skipped: 'backoff' };
        } else {
          failCount = 0;
        }
      }
      if (aiRound === null) return { ok: false, error: 'aiRound 不可用' };
      // 表情库清单只给「主名」（tag 里 @ 前面那段），控制 prompt 长度。
      let emojiHint = '';
      try {
        const all = listStickers();
        if (all.length > 0) {
          const names = all.map((x) => String(x.tag || '').split('@')[0].trim()).filter((n) => n !== '');
          if (names.length > 0) emojiHint = ' 你手上有这些表情包可选：' + names.join('、') + '。想发就写 [emoji:名字]，不是每句都要发。对方发来好看的新图/新表情时，你也可以自己用 sticker_add 收进库（不用问、不用说），但一轮最多收一个。';
        }
      } catch (e) {}
      // 2026-12-14：视频卡片单独处理——这家伙看不到视频画面（只能拿到封面和作者），
      // 绝不能再像之前那样说「看不了/是谜语/只看到截图」。按作者规则，用伴侣口吻自然回应。
      let videoHint = '';
      let gotSubtitle = false;
      if (String(polled.kind || '') === 'video') {
        // 2026-12-14：全自动读视频——抓直链→下载→video2agent 硬字幕→喂给 AI。
        // 注：run_code 里直接 spawn 的 worker 会随父进程被杀（E_WORKER_LOST），
        // 但在宿主进程（本调度器）里 spawn 是长活的，没问题。
        try {
          const vf = await fetchVideoFile(cfg.port);
          if (vf.ok === true) {
            note('[抖音私信] 视频已下载：' + Math.round(vf.bytes / 1024) + 'KB');
            const ing = await ingestAndDigest(vf.path, 240000);
            if (ing.ok === true) {
              const txt = digestToText(ing.digest, 80);
              videoHint += ' 我已经看过这个视频的字幕了，字幕如下：' + txt + '\n请根据这些字幕，用你的口吻自然回应，别把整段复述给主人。';
              gotSubtitle = true;
              note('[抖音私信] 视频字幕已读取（' + ing.videoId + '）');
            } else { note('[抖音私信] 视频分析失败：' + String(ing.why || '')); }
          } else { note('[抖音私信] 视频下载失败：' + String(vf.why || '')); }
        } catch (e) { let vc = ''; try { const c = e && e.cause ? e.cause : null; if (c) vc = ' cause=' + String(c.code || c.message || c).slice(0, 60); } catch (e3) {} note('[抖音私信] 视频处理异常：' + String(e && e.message ? e.message : e).slice(0, 80) + vc); }
        const au = String(polled.videoAuthor || '').trim();
        const who = au !== '' && au !== '四叶草' ? ('你分享的 @' + au + ' 的视频') : '你发的视频';
        if (gotSubtitle === true) {
          // 有字幕：真的看过内容了，直接按字幕自然回应。
          videoHint = '这次对方发来的是一个视频（' + who + '），你已经看过它的字幕了（字幕在上面）。用她的口吻自然说一句对这条视频的反应，可以点一下你看到的片段，别把整段字幕念出来。不要说「看不了/只看到图」，也不要说「我的视频」（除非作者就是四叶草）。';
        } else {
          videoHint = '这次对方发来的是一个视频（' + who + '），这次没拿到字幕，你只能看到封面和作者。别再说「看不了/是谜语/只看到一张图」，也别假装看懂了内容。就用她的口吻，自然地对这条视频说一句反应（比如好奇、撒娇、催她讲），可以问她讲啥了，但不要说「我的视频」（除非作者就是四叶草）。';
        }
      }
      const prompt = videoHint + '抖音上' + cfg.peer + '发来一句：「' + inbound.slice(0, 300) + '」。用你自己的口吻回一句，别超过 ' + cfg.maxReplyChars + ' 字，不要解释、不要复述对方的话。' + emojiHint;
      const raw = await aiRound(prompt);
      let reply = String(raw === undefined || raw === null ? '' : raw).trim();
      if (reply === '') return { ok: true, skipped: 'empty-reply' };
      if (reply.length > cfg.maxReplyChars) reply = reply.slice(0, cfg.maxReplyChars);
      // 2026-12-14：回复里的 [emoji:名字] 抽出来单独发表情（抖音表情会直接发送，不能混在文字里）。
      const emojiTags = [];
      reply = reply.replace(/\[emoji:([^\]]{1,20})\]/g, (_m, nm) => { emojiTags.push(String(nm).trim()); return ''; }).replace(/\s+/g, ' ').trim();
      const sent = await sendToPeer({ port: cfg.port, peer: cfg.peer }, reply);
      if (sent.ok !== true) {
        lastError = String(sent.why || 'send-failed').slice(0, 80);
        note('[抖音私信] 回复发送失败：' + lastError);
        failCount += 1;
        failKey = pendingKey;
        failUntil = Date.now() + Math.min(30, 5 * failCount) * 60 * 1000;
        return { ok: false, error: lastError, backoffMinutes: Math.min(30, 5 * failCount) };
      }
      lastError = '';
      failKey = '';
      failCount = 0;
      lastReplyAt = Date.now();
      // 发表情（每个单独发一次；失败不影响文字已送达）
      const emojiTried = [];
      for (const nm of emojiTags.slice(0, 2)) {
        try {
          // 2026-12-14 结论：**别用文件上传发表情**——抖音会发成「文件卡片」(03.webp) 而不是表情贴纸。
          // 正路是点表情面板（sendEmoji 已修好「点内部 imgBox/img」+ scrollIntoView）。
          // 本地表情库只负责「名字 → 该按哪个」的提示，不参与发送。
          const hit = findSticker(nm);
          const pick = hit.ok ? String(hit.item.i) : nm;
          const er = await sendEmoji({ port: cfg.port, peer: cfg.peer }, pick);
          emojiTried.push({ name: nm, via: 'panel', tag: hit.ok ? hit.item.tag : '', ok: er.ok === true });
        } catch (e) { emojiTried.push({ name: nm, ok: false }); }
      }
      await remember(cfg.peer, inbound, reply + (emojiTried.length > 0 ? ' （并发了表情：' + emojiTried.map((x) => x.name).join('、') + '）' : ''));
      note('[抖音私信] 已回复 ' + cfg.peer + '：' + reply.slice(0, 40));
      return { ok: true, replied: true, reply, emoji: emojiTried };
    } catch (error) {
      lastError = String(error && error.message ? error.message : error).slice(0, 100);
      { let cause = ''; try { const c = error && error.cause ? error.cause : null; if (c) cause = ' cause=' + String(c.code || c.message || c).slice(0, 80); } catch (e2) {}
        note('[抖音私信] tick 异常：' + lastError + cause); }
      // 2026-12-19：异常也退避，避免每轮重复唤醒 AI 会话（AI 回合自己 fetch failed 也走这条）
      if (pendingKey !== '') {
        failCount += 1;
        failKey = pendingKey;
        failUntil = Date.now() + Math.min(30, 5 * failCount) * 60 * 1000;
      }
      return { ok: false, error: lastError };
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (timer !== null) return;
    const cfg = readDmConfig();
    // 2026-12-14：去掉 unref()——实测 unref 后宿主空闲时定时器不触发，等于没跑。
    timer = setInterval(() => { void tick(); }, Math.max(1, cfg.pollMinutes) * 60 * 1000);
    // 首轮不用干等一个周期：20 秒后先跑一次（错开启动期，别和 bootstrap 抢）。
    const kick = setTimeout(() => { void tick(); }, 20000);
    if (typeof kick.unref === 'function') kick.unref();
    note('[抖音私信] 调度器已启动（' + cfg.pollMinutes + ' 分钟一轮；enabled=' + String(cfg.enabled) + '；20 秒后先跑首轮）');
  }

  function stop() {
    if (timer !== null) { clearInterval(timer); timer = null; }
  }

  function status() {
    const cfg = readDmConfig();
    return { enabled: cfg.enabled, peer: cfg.peer, pollMinutes: cfg.pollMinutes, lastReplyAt, lastError, running: timer !== null };
  }

  return { start, stop, tick, status };
}

export function getDouyinDmScheduler(deps) {
  if (singleton === null) singleton = createDouyinDmScheduler(deps);
  return singleton;
}

export default { createDouyinDmScheduler, getDouyinDmScheduler };
