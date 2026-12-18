/**
 * lib/douyin-dm.js —— 抖音私信轮询（2026-12-14 新建）
 *
 * 背景：老插件 dsh-douyin-watch 靠 agent/created 事件挂哨兵，新 DSH 不发这事件，
 * 12/7 起就再没起来。这里改成 channel 自己轮询，不依赖任何事件。
 *
 * 走浏览器 CDP（默认 9227）：读 `https://www.douyin.com/chat` 的 DOM。
 * DOM 契约（2026-12-14 实测，页面改版就要重新核对）：
 *   · 会话项   [class*="conversationConversationItemwrapper"]，首行文本是对方昵称
 *   · 消息体   [class*="messageMessageBoxmessageBody"]，内含 columnBox/rowBox
 *   · 正文     rowBox 里的 [class*="pureText"]
 *   · 谁发的   消息体里存在 [class*="isFromMe"] → 我发的
 *   · 顺序     getBoundingClientRect().top 升序（假列表，DOM 顺序不可靠）
 *   · 输入框   [contenteditable="true"]
 *
 * 硬规矩：只认主人会话（peer），别人的会话一律不读不回。
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PORT = 9227;
const DEFAULT_PEER = '四叶草';

/** CDP 连接（一次轮询用完即关，避免长期占着浏览器）。 */
async function connectCdp(port, wsUrlOverride) {
  const listUrl = `http://127.0.0.1:${port}/json/list`;
  const res = await fetch(listUrl, { signal: AbortSignal.timeout(6000) });
  const pages = await res.json();
  // 2026-12-14：可指定页签的 WS URL（抖音可能同时开两个 chat 页签，只有一个有内容）。
  const page = (typeof wsUrlOverride === 'string' && wsUrlOverride !== '')
    ? pages.find((t) => t.webSocketDebuggerUrl === wsUrlOverride)
    : pages.find((t) => t.type === 'page' && String(t.url).includes('douyin.com'));
  if (!page) throw new Error('没找到抖音页签（浏览器可能没开到抖音）');
  // Node 22+ 自带全局 WebSocket（DSH 运行时 v24），这里刻意不依赖 ws 包。
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  // 2026-12-14：加事件订阅（抖音视频直链要从 Network.requestWillBeSent 里抓）。
  const listeners = [];
  const onEvent = (fn) => { if (typeof fn === 'function') listeners.push(fn); };
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method && listeners.length > 0) { for (const fn of listeners) { try { fn(msg); } catch (e) {} } }
  });
  const call = (method, params) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expression) => {
    const out = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const r = out && out.result ? out.result : {};
    if (r.exceptionDetails) throw new Error('页面脚本异常：' + String(r.exceptionDetails.text || '').slice(0, 120));
    return r.result ? r.result.value : undefined;
  };
  return { ws, call, evaluate, onEvent, close: () => { try { ws.close(); } catch (e) {} } };
}

/** 当前页签是否在私信页。 */
async function isOnChatPage(cdp) {
  const href = await cdp.evaluate('location.href');
  return typeof href === 'string' && href.includes('/chat');
}

/** 读会话列表（只返回昵称，够判断主人在不在最上面）。 */
async function readConversations(cdp) {
  const raw = await cdp.evaluate(`(() => {
    const items = [...document.querySelectorAll('[class*="conversationConversationItemwrapper"]')];
    return items.map((e) => {
      const lines = String(e.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
      return {
        name: lines.length > 0 ? lines[0] : '',
        snippet: lines.length > 1 ? lines[1] : '',
        cur: /curConversation/.test(String(e.className || '')),
      };
    });
  })()`);
  return Array.isArray(raw) ? raw : [];
}

/** 点开庭会话（按昵称精确匹配）。返回是否点中。 */
async function openConversation(cdp, peerName) {
  const target = JSON.stringify(String(peerName === undefined ? '' : peerName));
  const r = await cdp.evaluate(`(() => {
    const want = ${target};
    const items = [...document.querySelectorAll('[class*="conversationConversationItemwrapper"]')];
    for (const it of items) {
      const lines = String(it.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
      const name = lines.length > 0 ? lines[0] : '';
      if (name !== want) continue;
      if (/curConversation/.test(String(it.className || ''))) return 'already';
      const rect = it.getBoundingClientRect();
      const opts = { bubbles: true, cancelable: true, view: window, clientX: rect.x + 30, clientY: rect.y + 20 };
      ['mousedown', 'mouseup', 'click'].forEach((t) => it.dispatchEvent(new MouseEvent(t, opts)));
      return 'clicked';
    }
    return 'not-found';
  })()`);
  return String(r);
}

/** 读当前会话的消息（按屏幕 y 升序 = 时间正序）。 */
async function readMessages(cdp) {
  const raw = await cdp.evaluate(`(() => {
    const bodies = [...document.querySelectorAll('[class*="messageMessageBoxmessageBody"]')];
    const out = [];
    for (const b of bodies) {
      const cb = b.querySelector('[class*="columnBox"]');
      const row = cb ? cb.querySelector('[class*="rowBox"]') : null;
      if (!row) continue;
      const t = row.querySelector('[class*="pureText"]');
      const txt = t ? String(t.innerText || '').trim() : '';
      const imgs = row.querySelectorAll('img').length;
      const hasSticker = !!row.querySelector('[class*="emoji"],[class*="Emoji"],[class*="sticker"],[class*="Sticker"]');
      // 2026-12-14：抖音「视频分享卡片」——DOM 是 MessageItemShareAwemecontainer，
      // 只有封面 + 作者名，没有文字，之前被误读成空/图片。这里单独认出来。
      const shareCard = row.querySelector('[class*="MessageItemShareAwemecontainer"]');
      let text = txt;
      let kind = 'text';
      let videoAuthor = '';
      let coverSrc = '';
      if (shareCard) {
        const authorEl = shareCard.querySelector('[class*="authorContainer"]');
        videoAuthor = authorEl ? String(authorEl.innerText || '').trim() : '';
        const coverEl = shareCard.querySelector('img[class*="awemeContainer"]') || shareCard.querySelector('img');
        coverSrc = coverEl ? String(coverEl.getAttribute('src') || '') : '';
        text = '[视频' + (videoAuthor ? '·作者' + videoAuthor : '') + ']';
        kind = 'video';
      } else if (text === '') {
        if (imgs > 0 || hasSticker) text = '[图片/表情]';
        else continue;
      }
      const rect = b.getBoundingClientRect();
      const imgEl = row.querySelector('img');
      out.push({
        y: Math.round(rect.top),
        fromMe: !!b.querySelector('[class*="isFromMe"]'),
        text: text.slice(0, 400),
        kind,
        videoAuthor,
        coverSrc,
        // 2026-12-14：带出图片地址，供「看到喜欢的表情就存下来」用。
        imgSrc: imgEl ? String(imgEl.getAttribute('src') || '') : '',
      });
    }
    out.sort((a, b) => a.y - b.y);
    return out;
  })()`);
  return Array.isArray(raw) ? raw : [];
}

/**
 * 抓取抖音私信里最近一条视频的若干帧（2026-12-14 跑通）。
 *
 * 为什么需要：私信里的视频是 MessageItemShareAwemecontainer 卡片，DOM 里只有封面+作者，
 * 没有视频 id。真身要这样拿：滚到卡片 → 点封面/播放图标 → 浏览器 video 元素就绪（blob 流）
 * → 用 seek + canvas.drawImage 抽帧导出 jpeg。抽出来的帧交给视觉模型读，就能「看懂」视频。
 *
 * 返回 { ok, frames: [{sec, path}], duration, author }。frames 是本地 jpg 路径。
 */
async function captureVideoFrames(options) {
  const opt = options || {};
  const port = Number(opt.port === undefined ? DEFAULT_PORT : opt.port);
  const times = Array.isArray(opt.times) && opt.times.length > 0 ? opt.times : [3, 12, 30, 60, 100];
  const os = await import('node:os');
  const path = await import('node:path');
  const outDir = String(opt.outDir === undefined ? path.join(os.homedir(), '.dsh', 'surfcore', 'douyin-video-frames') : opt.outDir);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  // 找有视频卡片的页签（有两个 chat 页签，只有一个真有内容）
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(6000) })).json();
  let target = null;
  for (const t of (Array.isArray(pages) ? pages : []).filter((x) => x.type === 'page' && String(x.url).includes('douyin.com'))) {
    const probe = await connectCdp(port, t.webSocketDebuggerUrl).catch(() => null);
    if (!probe) continue;
    try {
      const has = await probe.evaluate("document.querySelectorAll('[class*=\"MessageItemShareAwemecontainer\"]').length");
      if (Number(has) > 0) { target = t; break; }
    } catch (e) { /* skip */ } finally { probe.close(); }
  }
  if (!target) return { ok: false, why: 'no-video-card' };

  const cdp = await connectCdp(port, target.webSocketDebuggerUrl);
  try {
    // 滚到卡片，点封面 + playIcon，触发 video 加载
    const pos = await cdp.evaluate(`(() => {
      const c = document.querySelector('[class*="MessageItemShareAwemecontainer"]');
      if (!c) return null;
      c.scrollIntoView({ block: 'center' });
      const play = c.querySelector('[class*="playIcon"]');
      const img = c.querySelector('img');
      const r = (play || img || c).getBoundingClientRect();
      const authorEl = c.querySelector('[class*="authorName"]') || c.querySelector('[class*="authorContainer"]');
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), author: authorEl ? String(authorEl.innerText || '').trim() : '' };
    })()`);
    if (!pos || !(Number(pos.y) > 0)) return { ok: false, why: 'card-not-visible' };

    for (let k = 0; k < 2; k += 1) {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
      await new Promise((r) => setTimeout(r, 250));
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 1800));
    }
    const st = await cdp.evaluate("(() => { const v = document.querySelector('video'); return v ? { rs: v.readyState, dur: v.duration } : null; })()");
    if (!st || Number(st.rs) < 2) return { ok: false, why: 'video-not-ready', author: pos.author };

    const duration = Number(st.dur) || 0;
    const frames = [];
    for (const sec of times) {
      const at = Math.min(Number(sec), duration > 5 ? duration - 2 : Number(sec));
      await cdp.evaluate(`(async () => { const v = document.querySelector('video'); if (!v) return 0; try { v.currentTime = ${at}; } catch (e) {} await new Promise((r) => setTimeout(r, 1100)); return v.currentTime; })()`, true);
      const du = await cdp.evaluate("(() => { const v = document.querySelector('video'); if (!v || v.readyState < 2) return ''; const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c.toDataURL('image/jpeg', 0.7); })()");
      if (typeof du === 'string' && du.indexOf(',') > 0) {
        const buf = Buffer.from(du.slice(du.indexOf(',') + 1), 'base64');
        const fp = path.join(outDir, 'frame-' + String(at).replace('.', '_') + '-' + Date.now() + '.jpg');
        fs.writeFileSync(fp, buf);
        frames.push({ sec: at, path: fp, bytes: buf.length });
      }
    }
    return { ok: frames.length > 0, why: frames.length > 0 ? 'sent' : 'no-frames', frames, duration, author: pos.author };
  } finally {
    cdp.close();
  }
}

/** 发送一条文字。返回 { ok, why }。 */
async function sendText(cdp, text) {
  const body = String(text === undefined ? '' : text).trim();
  if (body === '') return { ok: false, why: 'empty' };
  const payload = JSON.stringify(body);
  const typed = await cdp.evaluate(`(() => {
    const ed = document.querySelector('[contenteditable="true"]');
    if (!ed) return 'no-editor';
    ed.focus();
    // 用 execCommand 让 React 受控组件收到变更
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(ed);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, ${payload});
    ed.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
    return String(ed.innerText || '').indexOf(${payload}) >= 0 ? 'typed' : 'mismatch';
  })()`);
  if (String(typed) !== 'typed') return { ok: false, why: String(typed) };

  // 点发送按钮：用 e2e 标识（2026-12-14 实测 class 含 messageMsgInputpublishBtn / e2e-send-msg-btn）。
  // 绝不按坐标猜——点错过一次会跳到用户主页（enter_from=chat），把会话状态搞乱。
  const clicked = await cdp.evaluate(`(() => {
    const btn = document.querySelector('[class*="publishBtn"],[class*="e2e-send-msg"]');
    if (!btn) return 'no-button';
    const r = btn.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => btn.dispatchEvent(new MouseEvent(t, opts)));
    return 'clicked';
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  // 校验：编辑器是否已空
  const left = await cdp.evaluate("(() => { const ed = document.querySelector('[contenteditable=\"true\"]'); return ed ? String(ed.innerText || '').replace(/[\u200b-\u200d\ufeff]/g, '').trim() : 'no-editor'; })()");
  const emptied = String(left) === '' || String(left) === 'no-editor';
  return { ok: emptied, why: emptied ? 'sent' : ('still-' + String(clicked) + '/' + String(left).slice(0, 20)) };
}

/** 一轮：只盯主人会话，返回主人发来的最后一条（若我还没回）。 */
/**
 * 2026-12-19：把「配置端口连不上就找已活抖音浏览器」抽成公共函数，
 * 供 pollOnce（私信轮询）和 fetchVideoFile（视频抓直链）共用——两者都栽在同一个漂端口上。
 * 返回可用端口；找不到就抛错。
 */
export async function resolveDouyinPort(port) {
  const want = Number(port) > 0 ? Number(port) : DEFAULT_PORT;
  try {
    const probe = await (await fetch(`http://127.0.0.1:${want}/json/list`, { signal: AbortSignal.timeout(6000) })).json();
    if (Array.isArray(probe)) {
      for (const t of probe) {
        if (t) {
          if (t.type === 'page') {
            if (String(t.url).includes('douyin.com')) return want;
          }
        }
      }
    }
  } catch (e) { /* 配置端口没活实例，走兜底 */ }
  const candidates = [9334, 9222, 9223, 9224, 9225, 9226];
  for (const p of candidates) {
    if (p === want) continue;
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(4000) })).json();
      if (Array.isArray(list)) {
        for (const t of list) {
          if (t) {
            if (t.type === 'page') {
              if (String(t.url).includes('douyin.com')) return p;
            }
          }
        }
      }
    } catch (e) { /* 这个端口没活实例，看下一个 */ }
  }
  throw new Error('找不到已登录抖音的浏览器（常见端口都试过了）');
}

/** 2026-12-19：连 CDP 时端口漂了也能找到——配置端口连不上就扫常见端口里的抖音页签。 */
async function connectDouyin(port) {
  try {
    return await connectCdp(port);
  } catch (firstErr) {
    const found = await resolveDouyinPort(port);
    return await connectCdp(found);
  }
}

async function pollOnce(options) {
  const opt = options || {};
  let port = Number(opt.port === undefined ? DEFAULT_PORT : opt.port);
  const peer = String(opt.peer === undefined ? DEFAULT_PEER : opt.peer).trim() || DEFAULT_PEER;
  // 2026-12-18：配置端口连不上时，兜底扫描常见调试端口找「已活的抖音浏览器」。
  // 实测 douyin-send 起的实例常在 9334（profile 校验会让 pickPort 跳过它、给出新端口），
  // 所以这里直接自己扫：哪个端口上有 douyin.com 页签就连哪个。
  // 旧逻辑死盯一个端口，浏览器漂了就连续「CDP: fetch failed」。
  let cdp = null;
  try {
    cdp = await connectCdp(port);
  } catch (firstErr) {
    try {
      port = await resolveDouyinPort(port);
      cdp = await connectCdp(port);
    } catch (fallbackErr) {
      let m = String(firstErr);
      if (firstErr) {
        if (firstErr.message) m = String(firstErr.message);
      }
      throw new Error('CDP: ' + m.slice(0, 100));
    }
  }
  try {
    if (!(await isOnChatPage(cdp))) {
      await cdp.evaluate(`location.href = 'https://www.douyin.com/chat'`);
      await new Promise((r) => setTimeout(r, 4000));
    }
    const convs = await readConversations(cdp);
    const mine = convs.find((c) => c.name === peer);
    if (!mine) return { ok: true, skipped: 'peer-not-in-list', convs: convs.map((c) => c.name) };
    const opened = await openConversation(cdp, peer);
    if (opened === 'clicked') await new Promise((r) => setTimeout(r, 1500));
    const msgs = await readMessages(cdp);
    if (msgs.length === 0) return { ok: true, skipped: 'no-messages' };
    // 从后往前找最后一条「对方发的」，且它之后没有我的回复
    let lastPeerIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].fromMe !== true) { lastPeerIdx = i; break; }
    }
    if (lastPeerIdx < 0) return { ok: true, skipped: 'no-inbound' };
    const after = msgs.slice(lastPeerIdx + 1).some((m) => m.fromMe === true);
    if (after) return { ok: true, skipped: 'already-replied' };
    const last = msgs[lastPeerIdx];
    return { ok: true, needReply: true, text: last.text, peer, kind: last.kind || 'text', videoAuthor: last.videoAuthor || '', coverSrc: last.coverSrc || '', tail: msgs.slice(-6) };
  } finally {
    cdp.close();
  }
}

/** 等某个选择器出现（最多约 waitMs）。 */
async function waitFor(cdp, selector, waitMs) {
  const budget = Number(waitMs === undefined ? 12000 : waitMs);
  const step = 600;
  for (let waited = 0; waited <= budget; waited += step) {
    const ok = await cdp.evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')');
    if (ok === true) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

/**
 * 用文件上传的方式发本地图片（2026-12-14）。
 * 走 input[type=file] + 「发送（1）」确认框，不依赖表情面板结构。
 * 抖音会把它当图片消息发出，比点面板稳得多。
 */
async function sendImageFile(options, filePath) {
  const opt = options || {};
  const port = Number(opt.port === undefined ? DEFAULT_PORT : opt.port);
  const peer = String(opt.peer === undefined ? DEFAULT_PEER : opt.peer).trim() || DEFAULT_PEER;
  const p = String(filePath === undefined ? '' : filePath).trim();
  if (p === '') return { ok: false, why: 'no-file' };
  const cdp = await connectDouyin(port);
  try {
    if (!(await isOnChatPage(cdp))) {
      await cdp.evaluate("location.href = 'https://www.douyin.com/chat'");
      await new Promise((r) => setTimeout(r, 4000));
    }
    await waitFor(cdp, '[class*="conversationConversationItemwrapper"]', 12000);
    const opened = await openConversation(cdp, peer);
    if (opened === 'not-found') return { ok: false, why: 'peer-not-found' };
    await waitFor(cdp, '[contenteditable="true"]', 12000);
    const before = await cdp.evaluate("document.querySelectorAll('[class*=\"messageMessageBoxmessageBody\"]').length");
    // 2026-12-14 踩过：表情面板开着时，「发送给X」确认框会被面板**盖住**，点「发送」点不到；
    // 但文件其实已经塞进去了（侧栏出现 [文件] xxx）。所以先把面板关掉再上传。
    await cdp.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:27,bubbles:true}))");
    await new Promise((r) => setTimeout(r, 400));
    await cdp.evaluate("(() => { const ed = document.querySelector('[contenteditable=\"true\"]'); if (ed) ed.focus(); return true; })()");
    await new Promise((r) => setTimeout(r, 500));
    const docRes = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
    const rootId = docRes && docRes.result ? docRes.result.root.nodeId : null;
    if (!rootId) return { ok: false, why: 'no-dom' };
    const q = await cdp.call('DOM.querySelector', { nodeId: rootId, selector: 'input[type="file"]' });
    const nodeId = q && q.result ? q.result.nodeId : 0;
    if (!nodeId) return { ok: false, why: 'no-file-input' };
    await cdp.call('DOM.setFileInputFiles', { files: [p], nodeId });
    // 等「发送给X」确认框真的出现再点，没出现就多等几轮。
    for (let i = 0; i < 8; i += 1) {
      const shown = await cdp.evaluate("(() => { const b = [...document.querySelectorAll('button,div[role=\"button\"]')].find((x) => /^发送/.test(String(x.innerText || '').replace(/\\s+/g, ''))); return !!b; })()");
      if (shown === true) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    await new Promise((r) => setTimeout(r, 500));
    const clicked = await cdp.evaluate(`(() => {
      const cands = [...document.querySelectorAll('button,div[role="button"],[class*="btn"]')];
      for (const b of cands) {
        const t = String(b.innerText || '').replace(/\\s+/g, '');
        if (t.indexOf('发送') !== 0) continue;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const o = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((k) => b.dispatchEvent(new MouseEvent(k, o)));
        return 'clicked:' + t.slice(0, 8);
      }
      return 'no-send-btn';
    })()`);
    await new Promise((r) => setTimeout(r, 3000));
    const after = await cdp.evaluate("document.querySelectorAll('[class*=\"messageMessageBoxmessageBody\"]').length");
    const grew = Number(after) > Number(before);
    return { ok: grew, why: grew ? 'sent' : ('click=' + String(clicked) + ' ' + before + '→' + after) };
  } finally {
    cdp.close();
  }
}

/** 列出当前表情面板里的表情（名 → 序号）。面板没开返回空数组。 */
async function listEmojiPanel(cdp) {
  // 面板刚开时条目可能还没渲染完 / 名字还没填，轮询几次再取。
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const raw = await cdp.evaluate(`(() => {
      const all = [...document.querySelectorAll('[class*="emojiEmojiItememojiItem"]')];
      const withDesc = all.filter((e) => e.querySelector('[class*="emojiItemDesc"]'));
      const use = withDesc.length > 0 ? withDesc : all.filter((e) => e.querySelector('img'));
      return use.map((e, i) => {
        const d = e.querySelector('[class*="emojiItemDesc"]');
        const img = e.querySelector('img');
        const nm = d ? String(d.innerText || '').trim() : '';
        return { i: i + 1, name: nm, hasImg: !!img, src: img ? String(img.getAttribute('src') || '').slice(0, 80) : '' };
      });
    })()`);
    const list = Array.isArray(raw) ? raw : [];
    if (list.length > 0) return list;
    await new Promise((r) => setTimeout(r, 700));
  }
  return [];
}

/** 打开表情面板（点输入区右侧那个 iconAction 图标）。 */
async function openEmojiPanel(cdp) {
  const opened = await cdp.evaluate(`(() => {
    if (document.querySelector('[class*="emojiEmojiItememojiItem"]')) return 'already';
    const el = document.querySelector('[class*="MsgInputiconAction"]');
    if (!el) return 'no-btn';
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => el.dispatchEvent(new MouseEvent(t, o)));
    return 'clicked';
  })()`);
  if (String(opened) === 'clicked') await new Promise((r) => setTimeout(r, 1200));
  return String(opened);
}

/**
 * 发一个抖音表情（按名字或序号）。2026-12-14 实测：
 * 点表情面板里的项会**直接发出去**（不进输入框），且面板自动关闭。
 * 用 JS dispatchEvent 就够；真实鼠标事件也行。发完读消息确认。
 */
async function sendEmoji(options, which) {
  const opt = options || {};
  const port = Number(opt.port === undefined ? DEFAULT_PORT : opt.port);
  const peer = String(opt.peer === undefined ? DEFAULT_PEER : opt.peer).trim() || DEFAULT_PEER;
  const spec = String(which === undefined ? '' : which).trim();
  if (spec === '') return { ok: false, why: 'empty' };
  const cdp = await connectCdp(port);
  try {
    if (!(await isOnChatPage(cdp))) {
      await cdp.evaluate("location.href = 'https://www.douyin.com/chat'");
      await new Promise((r) => setTimeout(r, 4000));
    }
    await waitFor(cdp, '[class*="conversationConversationItemwrapper"]', 12000);
    const opened = await openConversation(cdp, peer);
    if (opened === 'not-found') return { ok: false, why: 'peer-not-found' };
    await waitFor(cdp, '[contenteditable="true"]', 12000);
    await openEmojiPanel(cdp);
    const list = await listEmojiPanel(cdp);
    if (list.length === 0) return { ok: false, why: 'panel-empty' };
    let target = null;
    if (/^\d+$/.test(spec)) target = list.find((x) => x.i === Number(spec));
    else target = list.find((x) => x.name !== '' && x.name === spec) || list.find((x) => x.name !== '' && x.name.indexOf(spec) >= 0);
    if (!target) return { ok: false, why: 'not-found', available: list.map((x) => (x.name === '' ? '#' + x.i : x.name)) };
    // 2026-12-14：收藏分类的表情没有 emojiItemDesc，所以这里不能按 desc 过滤；
    // 而且真正可点的是项里的 imgBox/img（点外层 div 会被上层吞掉）。
    const clicked = await cdp.evaluate(`(() => {
      const items = [...document.querySelectorAll('[class*="emojiEmojiItememojiItem"]')];
      const t = items[${Number(target.i) - 1}];
      if (!t) return 'gone';
      t.scrollIntoView({ block: 'center' });
      const hit = t.querySelector('[class*="emojiItemimgBox"] img') || t.querySelector('[class*="imgBox"]') || t.querySelector('img') || t;
      const r = hit.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((k) => hit.dispatchEvent(new MouseEvent(k, o)));
      return 'clicked';
    })()`);
    await new Promise((r) => setTimeout(r, 1800));
    // 校验：最后一条是我发的、且是图片/表情
    const msgs = await readMessages(cdp);
    const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    const ok = !!(last && last.fromMe === true);
    return { ok, why: ok ? 'sent' : ('click=' + String(clicked) + ' last=' + (last ? last.text.slice(0, 12) : 'none')), name: target.name };
  } finally {
    cdp.close();
  }
}

/**
 * 发一条给主人。
 * 2026-12-14 实测：刷新或换页后右侧是空的，必须**先点开会话**输入框才存在，
 * 所以这里固定顺序：确保在私信页 → 点会话 → 等输入框 → 输入 → 点 e2e 发送。
 */
async function sendToPeer(options, text) {
  const opt = options || {};
  const port = Number(opt.port === undefined ? DEFAULT_PORT : opt.port);
  const peer = String(opt.peer === undefined ? DEFAULT_PEER : opt.peer).trim() || DEFAULT_PEER;
  const cdp = await connectDouyin(port);
  try {
    if (!(await isOnChatPage(cdp))) {
      await cdp.evaluate("location.href = 'https://www.douyin.com/chat'");
      await new Promise((r) => setTimeout(r, 4000));
    }
    if (!(await waitFor(cdp, '[class*="conversationConversationItemwrapper"]', 12000))) {
      return { ok: false, why: 'no-conversation-list' };
    }
    const opened = await openConversation(cdp, peer);
    if (opened === 'not-found') return { ok: false, why: 'peer-not-found' };
    if (!(await waitFor(cdp, '[contenteditable="true"]', 12000))) {
      return { ok: false, why: 'no-editor' };
    }
    return await sendText(cdp, text);
  } finally {
    cdp.close();
  }
}

export { connectCdp, isOnChatPage, readConversations, openConversation, readMessages, sendText, pollOnce, sendToPeer, sendEmoji, listEmojiPanel, openEmojiPanel, sendImageFile, captureVideoFrames };
export default { pollOnce, sendToPeer, sendEmoji, sendImageFile };
