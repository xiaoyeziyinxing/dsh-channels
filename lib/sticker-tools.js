/**
 * lib/sticker-tools.js —— 表情库工具（2026-12-14）
 *
 * 主人在抖音聊到新表情时，紫轩可以自己收进库、自己命名、自己发。
 * 三个工具：
 *   sticker_list   看库里有什么（序号 + 标签）
 *   sticker_add    把聊天里看到的图存进库并命名
 *   sticker_send   按名字/序号发一个出去
 *
 * 开关：channels.json 的 douyinDm.enabled（跟私信同一个开关，默认关）。
 */
import { listStickers, findSticker, saveStickerFromUrl, refreshFromPanel, catalogText, stickerStats } from './sticker-library.js';
import { connectCdp, sendEmoji, readMessages, openConversation, isOnChatPage } from './douyin-dm.js';
import { readChannels } from './store.js';

const TEXT = (t) => [{ type: 'text', text: String(t) }];
const errText = (e) => (e && e.message ? String(e.message) : String(e));

function dmCfg() {
  const out = { enabled: false, peer: '四叶草', port: 9227 };
  try {
    const cfg = readChannels();
    const raw = cfg && cfg.douyinDm && typeof cfg.douyinDm === 'object' ? cfg.douyinDm : {};
    if (raw.enabled === true) out.enabled = true;
    if (typeof raw.peer === 'string' && raw.peer.trim() !== '') out.peer = raw.peer.trim();
    const pp = Number(raw.port);
    if (Number.isFinite(pp) && pp > 0) out.port = Math.round(pp);
  } catch (e) {}
  return out;
}

export function registerStickerTools(ctx, o) {
  const log = typeof (o && o.log) === 'function' ? o.log : () => {};
  const tools = ctx && ctx.tools;
  if (!tools || typeof tools.register !== 'function') return { ok: false, registered: [], error: 'ctx.tools.register 不可用' };

  const outSchema = {
    schema: { type: 'object', additionalProperties: true },
    render: (_a, v) => {
      if (v && Array.isArray(v.content)) return v.content;
      let body = '';
      try { body = JSON.stringify(v, null, 1); } catch (e) { body = String(v); }
      return TEXT(String(body === undefined ? '' : body).slice(0, 4000));
    },
  };

  const specs = [
    {
      name: 'sticker_list',
      description: '看抖音表情库里有什么（序号 + 标签）。想看某个表情叫什么、或者想确认哪个能发，用这个。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        const st = stickerStats();
        return { ok: true, count: st.count, catalog: catalogText() };
      },
    },
    {
      name: 'sticker_add',
      description: '把一张图存进表情库并命名，以后能按名字发。参数 url 可以留空——留空时会自动取抖音聊天里对方发的最后一张图。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '图片地址；留空则取聊天里对方最后发的图' },
          tag: { type: 'string', description: '标签，形如「生气@这表情我收了」。@ 前面是主名（按名字发时用）' },
        },
        required: ['tag'],
        additionalProperties: false,
      },
      async execute(args) {
        const a = args || {};
        const tag = String(a.tag === undefined ? '' : a.tag).trim();
        if (tag === '') return { ok: false, error: 'tag 不能为空' };
        let url = String(a.url === undefined ? '' : a.url).trim();
        const cfg = dmCfg();
        if (url === '') {
          if (cfg.enabled !== true) return { ok: false, error: '没开 douyinDm，拿不到聊天里的图' };
          const cdp = await connectCdp(cfg.port);
          try {
            if (!(await isOnChatPage(cdp))) return { ok: false, error: '不在抖音私信页' };
            await openConversation(cdp, cfg.peer);
            await new Promise((r) => setTimeout(r, 1200));
            const msgs = await readMessages(cdp);
            const pics = msgs.filter((m) => m.fromMe !== true && m.imgSrc && String(m.imgSrc).indexOf('http') === 0);
            if (pics.length === 0) return { ok: false, error: '聊天里没有可收的图' };
            url = String(pics[pics.length - 1].imgSrc);
          } finally { cdp.close(); }
        }
        const saved = await saveStickerFromUrl(url, tag, { kind: 'pic' });
        if (saved.ok !== true) return { ok: false, error: saved.why };
        log('[表情库] 收进：' + tag + '（#' + saved.item.i + '，' + saved.why + '）');
        return { ok: true, why: saved.why, item: { i: saved.item.i, tag: saved.item.tag } };
      },
    },
    {
      name: 'sticker_send',
      description: '按名字或序号发一个抖音表情给主人。名字支持标签主名/别名（如「思考」「正在思考」），也可以给序号。',
      parameters: {
        type: 'object',
        properties: { which: { type: 'string', description: '名字或序号' } },
        required: ['which'],
        additionalProperties: false,
      },
      async execute(args) {
        const a = args || {};
        const cfg = dmCfg();
        if (cfg.enabled !== true) return { ok: false, error: 'douyinDm 没开' };
        const hit = findSticker(a.which);
        if (hit.ok !== true) {
          return { ok: false, error: hit.why, candidates: hit.candidates ? hit.candidates.slice(0, 20) : [] };
        }
        // 只有 kind=emoji 的能按面板序号发；pic 类型的面板里没有
        if (hit.item.kind === 'pic') {
          return { ok: false, error: '这个是从聊天里收的图，不在抖音表情面板里，发不了贴纸（面板只认抖音自己的收藏）', item: hit.item.tag };
        }
        const r = await sendEmoji({ port: cfg.port, peer: cfg.peer }, String(hit.item.i));
        return { ok: r.ok === true, why: r.why, sent: hit.item.tag };
      },
    },
    {
      name: 'sticker_refresh',
      description: '抖音收藏里加了新表情后，重新同步一遍表情库（保留已命名的标签）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        const cfg = dmCfg();
        if (cfg.enabled !== true) return { ok: false, error: 'douyinDm 没开' };
        const cdp = await connectCdp(cfg.port);
        try {
          if (!(await isOnChatPage(cdp))) return { ok: false, error: '不在抖音私信页' };
          await openConversation(cdp, cfg.peer);
          await new Promise((r) => setTimeout(r, 800));
          // 开面板
          await cdp.evaluate(`(() => {
            if (document.querySelector('[class*="emojiEmojiItememojiItem"]')) return 'already';
            const el = document.querySelector('[class*="MsgInputiconAction"]');
            if (!el) return 'no-btn';
            const b = el.getBoundingClientRect();
            const o = { bubbles: true, cancelable: true, view: window, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
            ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => el.dispatchEvent(new MouseEvent(t, o)));
            return 'clicked';
          })()`);
          await new Promise((r) => setTimeout(r, 1800));
          const r = await refreshFromPanel(cdp);
          return r;
        } finally { cdp.close(); }
      },
    },
  ];

  const registered = [];
  for (const spec of specs) {
    try {
      tools.register({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        output: outSchema,
        isConcurrencySafe: true,
        async execute(args) {
          try { return await spec.execute(args); } catch (e) { return { ok: false, error: errText(e) }; }
        },
      });
      registered.push(spec.name);
    } catch (e) { log('[表情库] 注册 ' + spec.name + ' 失败：' + errText(e)); }
  }
  return { ok: registered.length === specs.length, registered };
}

export default { registerStickerTools };
