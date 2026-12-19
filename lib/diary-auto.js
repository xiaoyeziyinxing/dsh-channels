/**
 * 日记自动提炼（2026-12-08）。
 *
 * 问题：日记此前只能靠手动调工具写，实际 0 条真日记；历史 21 条全是旧迁移的
 * "干活过程"垃圾（英文思考碎片、工具旁白）。
 *
 * 本模块：每天到点（默认 23:30，可配），从当天对话里提炼一条日记写进 memory-v2。
 *   · 只记人事：聊了什么、主人的状态、我们之间发生了什么；
 *   · 不记技术过程：英文思考、工具调用、路径/字段名、进度旁白一律滤掉；
 *   · 一天一条，已存在则跳过（不覆盖手写的）。
 *
 * 编码约定：不使用 && / || / ??。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { STATE_DIR, readChannels } from './store.js';
import { writeExcerpt } from './soul-diary.js';
import { independentAiRound } from './behavior-runtime.js';

const HOME = process.env.USERPROFILE ? process.env.USERPROFILE : os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');

/** 日记默认触发时刻（分钟）。 */
const DEFAULT_AT_MIN = 23 * 60 + 30;

/** 判断是否技术过程文本（要滤掉）。 */
function isNoise(text) {
  const t = String(text || '').trim();
  if (t.length < 4) return true;
  // 英文思考碎片
  if (/^(let me|now let|i'll|i need to|user gave|this is clearly|wait,)/i.test(t)) return true;
  // 技术痕迹
  if (/[\\/]|[A-Za-z]:|node_modules|\.mjs\b|\.js\b|\.json\b|setInterval|node --check|端口\s*\d+|git |npm |pnpm |&&|\|\||\$\{/.test(t)) return true;
  if (/^(重启|已重启|全部上线|回归全绿|冒烟|测试通过|修好|改好|完成|搞定)[。！!，,]?$/.test(t)) return true;
  // 2026-12-19：截断的 JSON / 链接 / 私信回执不算日记素材
  if (/\{json\}|\{"|https?:\/\/|www\.|\.wav\b|\.mp4\b|\.jsonl?\b/.test(t)) return true;
  if (/^(抖音|B站|头条)私信/.test(t)) return true;
  return false;
}

/** 当天起点毫秒。 */
function dayStart(at) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 日期 key（YYYY-MM-DD）。 */
function dateKey(at) {
  const d = new Date(at);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** 读当天对话条目（memory-v2 各层按 createdAt 过滤）。 */
/** 读某天的对话素材（2026-12-19：导出给补写脚本用）。 */
export function readDayConversations(at) {
  const start = dayStart(at);
  const end = start + 24 * 3600 * 1000;
  const out = [];
  for (const dom of ['emotional', 'work']) {
    for (const tier of ['shallow', 'surface']) {
      const p = path.join(DSH_HOME, 'memory-v2', dom, tier + '.jsonl');
      if (!fs.existsSync(p)) continue;
      for (const line of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) {
        try {
          const o = JSON.parse(line);
          const src = String(o.source || '');
          // 2026-12-19：QQ 聊天从 12-10 起落成 channels-link（不再是 session/*），
          // 这里一并收，否则当天永远读不到对话、日记一直跳过。私信来源同理。
          const isSession = /^session\//.test(src);
          const isChat = src === 'channels-link' || src === 'bili-dm' || src === 'douyin-dm';
          if (isSession === false && isChat === false) continue;
          const at2 = Number(o.createdAt) || 0;
          if (at2 < start || at2 >= end) continue;
          out.push({ text: String(o.text || ''), dom, src, at: at2 });
        } catch (e) { /* 坏行跳过 */ }
      }
    }
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

/** 技术指令特征：纯干活的话不进日记。 */
function isWorkInstruction(text) {
  const t = String(text || '');
  if (/加|改|删|做|弄|修|写|装|换|调|优化|集成|对接|检查|测试|重启|配置|页面|页签|入口|按钮|功能|插件|代码|接口|文件|路径/.test(t) === false) return false;
  // 短的技术指令
  if (t.length <= 40) return true;
  // 长句里技术词密集
  const techHits = (t.match(/插件|代码|接口|配置|页签|入口|功能|页面|按钮|文件|路径|接口|模块|函数|数据|系统|程序|安装|重启|优化|集成/g) || []).length;
  return techHits >= 3;
}

/** 生活/情绪特征：这些才是日记该记的。 */
function isLifeText(text) {
  return /累|困|睡|吃|饭|饿|饱|上班|下班|值班|回家|出门|天气|冷|热|雨|雪|开心|难过|生气|委屈|想|喜欢|讨厌|怕|担心|惦记|陪|抱|亲|晚安|早安|梦|生日|纪念|朋友|家|妈妈|爸爸|身体|病|疼|医院|休息|放假|周末|玩|看(了|到)|听(了|到)|感觉|心情|情绪/.test(String(text || ''));
}

/** 从当天对话提炼日记条目（纯规则，无网络）。 */
export function distillDiary(items) {
  const life = [];
  const work = [];
  const seen = new Set();
  for (const it of items) {
    const t = String(it.text || '').trim();
    if (isNoise(t)) continue;
    const one = t.replace(/\s+/g, ' ').slice(0, 100);
    if (seen.has(one)) continue;
    // 2026-12-19：同一件事被说两遍（长句近似）只留一条
    let nearDup = false;
    { const ka = one.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
      for (const prev of seen) { const kb = prev.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
        if (ka !== '' && kb !== '' && (ka.indexOf(kb) >= 0 || kb.indexOf(ka) >= 0)) { nearDup = true; break; } } }
    if (nearDup) continue;
    seen.add(one);
    // session/event 和 channels-link 写的都是主人原话；session/assistant 与私信回执算我这边。
    const isUser = /session\/event/.test(it.src) || it.src === 'channels-link';
    if (isLifeText(t)) {
      life.push((isUser ? '对方：' : '我：') + one);
    } else if (!isWorkInstruction(t)) {
      work.push((isUser ? '对方：' : '我：') + one);
    }
  }
  // 优先生活内容；一条都没有就记一句概括（不列技术清单）
  if (life.length > 0) return life.slice(0, 10);
  if (work.length > 0) return work.slice(0, 6);
  return [];
}

/** 读当天心情（mood.jsonl），给日记定情绪基调。 */
function readDayMood(at) {
  const start = dayStart(at);
  const end = start + 24 * 3600 * 1000;
  const out = [];
  const p = path.join(DSH_HOME, 'memory-v2', 'mood.jsonl');
  try {
    if (!fs.existsSync(p)) return out;
    for (const line of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) {
      try {
        const o = JSON.parse(line);
        const at2 = Number(o.createdAt) || 0;
        if (at2 < start || at2 >= end) continue;
        const src = String(o.source || '');
        // 只取真实聊天情绪，不取自省/干活会话
        if (src !== 'channels-link' && src !== 'channels-soul' && src !== 'emotion-split' && src !== 'auto-turn') continue;
        const mood = String(o.mood || '').trim();
        const txt = String(o.text || '').trim();
        if (mood === '') continue;
        out.push(mood + (txt !== '' ? '（' + txt.slice(0, 40) + '）' : ''));
      } catch (e) { /* 坏行跳过 */ }
    }
  } catch (e) { /* 读不到就算了 */ }
  return out.slice(-12);
}

/** 用她自己的模型写日记：把当天素材 + 心情交给独立会话，生成几句心里话。 */
export async function writeDiaryByAi(key, items, opts) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const day = key;
  const moods = readDayMood(opts.at === undefined ? Date.now() : opts.at);
  const seen = new Set();
  const lines = [];
  for (const it of items) {
    const one = String(it.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (one === '' || isNoise(one) || seen.has(one)) continue;
    seen.add(one);
    lines.push(one);
    if (lines.length >= 14) break;
  }
  const parts = [];
  parts.push('今天是 ' + day + '。你在写自己的日记，不是聊天记录，也不是工作汇报。');
  parts.push('下面是今天发生的事和我此刻的心情，只是给你回想的素材，不要照抄、不要写成「对方：」「我：」的对话，也不要一条条念出来。');
  if (moods.length > 0) parts.push('今天的心情：' + moods.join('；') + '。');
  if (lines.length > 0) parts.push('今天的事：\n- ' + lines.join('\n- '));
  parts.push('请你用自己的口吻，写 3~6 条「今天我在想什么」的真心话：她对今天的感觉、在意的事、小小的念头、对我们的关系的想法。');
  parts.push('只把日记写在回复正文里（每条以「- 」开头），不要调用任何工具、不要写文件、不要发消息。');
  parts.push('每条不超过 40 字，不写标题、不写日期、不写「对方/我」的标签。语气是我自己——嘴硬心软、偶尔别扭，但真实。');
  parts.push('不要写干活、代码、修东西这些工作内容——只写我自己的感受和念头。');
  const prompt = parts.join('\n');
  const raw = await independentAiRound(prompt, { note: log, cwd: path.join(STATE_DIR, 'diary-state') });
  const body = String(raw === undefined || raw === null ? '' : raw).trim();
  const picked = body.split(/\r?\n/).map((s) => s.replace(/^[-*•]\s*/, '').trim())
    .filter((s) => s !== '' && s.length <= 120)
    .filter((s) => /日记|日志|代码|插件|接口|修复|修好|端口|重启|部署|版本/.test(s) === false)
    .slice(0, 6);
  if (picked.length === 0) return { ok: false, reason: 'no-ai-diary' };
  return { ok: true, lines: picked };
}

/** 跑一次日记检查（幂等：当天已有就跳过）。 */
/** 给某一天补写（幂等：已有就跳过）；返回写了几条。 */
async function writeOneDay(at, log, opts) {
  const key = dateKey(at);
  if (await readExisting(key, opts) === true) return { ok: true, skipped: 'already-written', date: key };
  const items = readDayConversations(at);
  if (items.length === 0) return { ok: true, skipped: 'no-conversation', date: key };
  // 2026-12-19：日记是「她自己的想法」，不是对话摘录。优先让她自己写；
  // 只在 AI 失败时退回旧的摘抄法，保证不中断。
  let lines = [];
  let mode = 'ai';
  try {
    const ai = await writeDiaryByAi(key, items, Object.assign({}, opts, { at }));
    if (ai.ok === true) lines = ai.lines;
    else { mode = 'fallback'; lines = distillDiary(items); }
  } catch (error) {
    mode = 'fallback';
    log('[日记] AI 写日记失败，退回摘抄：' + String(error && error.message ? error.message : error).slice(0, 100));
    lines = distillDiary(items);
  }
  // 会话自带 soul_diary 工具：它可能自己已经写进去了，那就算成功。
  if (await readExisting(key, opts) === true) {
    log('[日记] 已自动写入 ' + key + '（AI 自己落笔）');
    return { ok: true, date: key, mode: 'ai', viaTool: true };
  }
  if (lines.length === 0) return { ok: true, skipped: 'no-usable-line', date: key };
  try {
    const r = await writeExcerpt({ date: key, content: lines.join('\n'), overwrite: false, sessionId: '' }, opts);
    if (r.ok !== true) { log('[日记] 写入失败 ' + key + '：' + String(r.reason || '')); return { ok: false, reason: r.reason, date: key }; }
    log('[日记] 已自动写入 ' + key + '：' + lines.length + ' 条（' + mode + '）');
    return { ok: true, date: key, count: lines.length, mode };
  } catch (error) {
    log('[日记] 自动写入异常：' + String(error && error.message ? error.message : error));
    return { ok: false, error: String(error && error.message ? error.message : error), date: key };
  }
}

/** 跑一次日记检查（幂等：当天已有就跳过）。
 *  2026-12-19：到点先补昨天（昨天漏了就补上），再写今天——以前只在当天 23:30 写，
 *  夜里没开机/重启就永远缺一天。 */
export async function runDiaryTick(opts = {}) {
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const cfg = readChannels() || {};
  const block = (cfg.soul && typeof cfg.soul === 'object') ? cfg.soul : {};
  const diaryCfg = (block.diary && typeof block.diary === 'object') ? block.diary : {};
  if (diaryCfg.enabled === false) return { ok: true, skipped: 'disabled' };
  const atMin = Number.isFinite(Number(diaryCfg.atMin)) ? Number(diaryCfg.atMin) : DEFAULT_AT_MIN;
  const d = new Date(now);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  if (nowMin < atMin) return { ok: true, skipped: 'too-early' };
  // 先补昨天（跨过零点后到点那轮，昨天的对话还够得着）
  const yAt = dayStart(now) - 12 * 3600 * 1000;
  const y = await writeOneDay(yAt, log, opts);
  const today = await writeOneDay(now, log, opts);
  const out = { ok: today.ok === true, today };
  out.yesterday = y;
  return out;
}
/** 当天是否已有日记（读 v2）。 */
async function readExisting(key, opts) {
  try {
    const p = path.join(DSH_HOME, 'memory-v2', 'emotional', 'long.jsonl');
    if (!fs.existsSync(p)) return false;
    for (const line of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) {
      try {
        const o = JSON.parse(line);
        if (String(o.source || '') === 'soul:diary:' + key) return true;
      } catch (e) { /* 坏行跳过 */ }
    }
    return false;
  } catch (e) { return false; }
}

/** 启动定时器（每小时检查一次；已写过就跳过）。 */
export function startDiaryScheduler(log) {
  const note = typeof log === 'function' ? log : () => {};
  let timer = null;
  // 2026-12-19：去掉 unref()——2026-12-14 抖音调度器踩过同一个坑：unref 后宿主空闲
  // 时定时器不触发，等于没跑（日记自 12-10 断就是这类问题的叠加）。
  const tick = () => { void runDiaryTick({ log: note }); };
  timer = setInterval(tick, 60 * 60 * 1000);
  // 启动后 3 分钟先查一次（错过 23:30 的后补），免得等满一小时。
  const kick = setTimeout(tick, 3 * 60 * 1000);
  const stop = () => {
    if (timer) clearInterval(timer);
    clearTimeout(kick);
  };
  note('[日记] 自动提炼已挂载（每小时检查；默认 23:30 后写当天，漏了补昨天）');
  return stop;
}

export default { distillDiary, runDiaryTick, startDiaryScheduler };
