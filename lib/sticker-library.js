/**
 * lib/sticker-library.js —— 本地表情库（2026-12-14）
 *
 * 为什么要有它：抖音表情面板每次都要「开会话 → 开面板 → 数第几个 → 点内部 img」，
 * 慢、脆、还容易点错（真踩过：点外层 div 没反应）。改成把收藏表情一次性下载到本地，
 * 以后按名字/标签直接取文件，用**文件上传**发出去，不再依赖面板结构。
 *
 * 目录结构（~/.dsh/surfcore/douyin-stickers/）：
 *   01.webp … 50.webp     图片本体
 *   index.json            [{ i, file, tag }]，tag 形如「思考@正在思考」
 *   meta.json             下载时的原始元信息
 *
 * 用法：
 *   listStickers()                  → 全部条目
 *   findSticker('思考')             → 按 tag/别名/序号模糊找
 *   refreshFromDouyin(cdp)          → 从抖音面板重新抓一遍（新增收藏后调用）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function homeDir() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME;
  // 2026-12-14：PT C 沙箱里 HOME / USERPROFILE 都可能是 undefined，只有 os.homedir() 靠谱。
  return path.join(os.homedir(), '.dsh');
}

export function stickerDir() {
  return path.join(homeDir(), 'surfcore', 'douyin-stickers');
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return fallback; }
}

/** 全部表情条目（读 index.json；没有就按目录里的图片现拼）。 */
export function listStickers() {
  const dir = stickerDir();
  if (!fs.existsSync(dir)) return [];
  const idx = readJson(path.join(dir, 'index.json'), null);
  const files = fs.readdirSync(dir).filter((f) => /^\d+\.(png|jpg|jpeg|webp|gif)$/i.test(f)).sort();
  if (idx && Array.isArray(idx.items) && idx.items.length > 0) {
    const have = new Map(files.map((f) => [parseInt(f, 10), f]));
    return idx.items
      .filter((it) => have.has(Number(it.i)))
      .map((it) => ({ i: Number(it.i), file: have.get(Number(it.i)), tag: String(it.tag ? it.tag : ''), full: path.join(dir, have.get(Number(it.i))) }));
  }
  return files.map((f) => ({ i: parseInt(f, 10), file: f, tag: '', full: path.join(dir, f) }));
}

/**
 * 找表情。spec 可以是：
 *   · 序号（"3"）
 *   · tag（"思考"）
 *   · tag 的别名（tag 里 @ 前后任一段，如「正在思考」）
 *   · 文件名（"03.webp"）
 * 返回 { ok, item } 或 { ok:false, why, candidates }
 */
export function findSticker(spec) {
  const s = String(spec === undefined ? '' : spec).trim();
  if (s === '') return { ok: false, why: 'empty' };
  const all = listStickers();
  if (all.length === 0) return { ok: false, why: 'library-empty' };

  if (/^\d+$/.test(s)) {
    const hit = all.find((x) => x.i === Number(s));
    if (hit) return { ok: true, item: hit };
  }
  if (/\.(png|jpg|jpeg|webp|gif)$/i.test(s)) {
    const hit = all.find((x) => x.file.toLowerCase() === s.toLowerCase());
    if (hit) return { ok: true, item: hit };
  }
  // tag 精确 → 别名精确 → 包含
  const exact = all.find((x) => x.tag === s);
  if (exact) return { ok: true, item: exact };
  const alias = all.find((x) => {
    const parts = x.tag.split('@').map((p) => p.trim());
    return parts.indexOf(s) >= 0;
  });
  if (alias) return { ok: true, item: alias };
  const loose = all.filter((x) => x.tag.indexOf(s) >= 0);
  if (loose.length === 1) return { ok: true, item: loose[0] };
  if (loose.length > 1) return { ok: false, why: 'ambiguous', candidates: loose.map((x) => ({ i: x.i, tag: x.tag })) };
  return { ok: false, why: 'not-found', candidates: all.map((x) => ({ i: x.i, tag: x.tag })) };
}

/** 把标签文本整理成一行给人看/给模型看。 */
export function catalogText() {
  const all = listStickers();
  if (all.length === 0) return '表情库是空的';
  const lines = all.map((x) => x.i + '. ' + (x.tag === '' ? x.file : x.tag));
  return '本地表情库（共' + all.length + '个）：\n' + lines.join('\n');
}

/**
 * 把一个网络图片存进表情库并命名（2026-12-14）。
 * 用途：聊天里看到喜欢的表情/图，自己存下来以后能用。
 * @param {string} url   图片地址
 * @param {string} tag   标签，形如「生气@这表情我收了」
 * @param {object} opt   { kind: 'emoji'|'pic' }（emoji 表示能按面板序号发；pic 表示只能当图发）
 */
export async function saveStickerFromUrl(url, tag, opt) {
  const u = String(url === undefined ? '' : url).trim();
  if (!/^https?:/i.test(u)) return { ok: false, why: 'bad-url' };
  const name = String(tag === undefined ? '' : tag).trim();
  if (name === '') return { ok: false, why: 'empty-tag' };
  const dir = stickerDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  let buf;
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(20000) });
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) { return { ok: false, why: 'fetch-failed' }; }
  if (buf.length < 200) return { ok: false, why: 'too-small' };
  let ext = 'bin';
  if (buf[0] === 0x89) ext = 'png';
  else if (buf[0] === 0xFF && buf[1] === 0xD8) ext = 'jpg';
  else if (buf.slice(0, 4).toString() === 'RIFF') ext = 'webp';
  else if (buf.slice(0, 3).toString() === 'GIF') ext = 'gif';
  if (ext === 'bin') return { ok: false, why: 'unknown-format' };

  const idxFile = path.join(dir, 'index.json');
  const idx = readJson(idxFile, { items: [] });
  const items = Array.isArray(idx.items) ? idx.items : [];
  // 去重：同 tag 已存在就不重复加
  const dup = items.find((x) => x.tag === name);
  if (dup) return { ok: true, why: 'already', item: dup };
  // 2026-12-19：同一条网络图（src 相同）不重复入库——否则同一张图每轮都换个新 tag 再加一遍
  const dupSrc = items.find((x) => x.src && x.src === u);
  if (dupSrc) return { ok: true, why: 'already', item: dupSrc };
  const maxI = items.reduce((m, x) => (Number(x.i) > m ? Number(x.i) : m), 0);
  const i = maxI + 1;
  const file = String(i).padStart(2, '0') + '.' + ext;
  fs.writeFileSync(path.join(dir, file), buf);
  items.push({ i, file, tag: name, kind: String((opt && opt.kind) || 'pic'), src: u, at: Date.now() });
  fs.writeFileSync(idxFile, JSON.stringify({ updatedAt: Date.now(), items }, null, 1), 'utf8');
  return { ok: true, why: 'added', item: { i, file, tag: name, full: path.join(dir, file) } };
}

/** 库容量：有几个、最大序号（给调度器判断要不要继续加）。 */
export function stickerStats() {
  const all = listStickers();
  return { count: all.length, maxI: all.reduce((m, x) => (x.i > m ? x.i : m), 0) };
}

/**
 * 从抖音收藏面板重新同步一遍（2026-12-14）。
 * 保留已有 tag：同一个图（按 src 尾段 hash 比对不了，就按序号位置保留），
 * 新增的补上「新收藏@待命名N」，方便以后自己取名。
 * @param {object} cdp  connectCdp 返回的对象（已连上抖音页签）
 */
export async function refreshFromPanel(cdp) {
  const listed = await cdp.evaluate(`(() => {
    const items = [...document.querySelectorAll('[class*="emojiEmojiItememojiItem"]')];
    return items.map((e) => { const img = e.querySelector('img'); return img ? String(img.getAttribute('src') || '') : ''; }).filter((s) => s !== '');
  })()`);
  const urls = Array.isArray(listed) ? listed : [];
  if (urls.length === 0) return { ok: false, why: 'panel-empty' };

  const dir = stickerDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const idxFile = path.join(dir, 'index.json');
  const idx = readJson(idxFile, { items: [] });
  const old = Array.isArray(idx.items) ? idx.items : [];
  const oldByI = new Map(old.map((x) => [Number(x.i), x]));

  const items = [];
  let added = 0;
  for (let k = 0; k < urls.length; k += 1) {
    const i = k + 1;
    const prev = oldByI.get(i);
    let file = prev ? prev.file : '';
    if (file === '' || !fs.existsSync(path.join(dir, file))) {
      try {
        const res = await fetch(urls[k], { signal: AbortSignal.timeout(15000) });
        const buf = Buffer.from(await res.arrayBuffer());
        let ext = 'bin';
        if (buf[0] === 0x89) ext = 'png';
        else if (buf[0] === 0xFF && buf[1] === 0xD8) ext = 'jpg';
        else if (buf.slice(0, 4).toString() === 'RIFF') ext = 'webp';
        else if (buf.slice(0, 3).toString() === 'GIF') ext = 'gif';
        if (ext === 'bin') continue;
        file = String(i).padStart(2, '0') + '.' + ext;
        fs.writeFileSync(path.join(dir, file), buf);
      } catch (e) { continue; }
    }
    const tag = prev && prev.tag ? prev.tag : ('新收藏@待命名' + i);
    if (!prev) added += 1;
    items.push({ i, file, tag, kind: (prev && prev.kind) || 'emoji', at: (prev && prev.at) || Date.now() });
  }
  fs.writeFileSync(idxFile, JSON.stringify({ updatedAt: Date.now(), items }, null, 1), 'utf8');
  return { ok: true, total: items.length, added };
}

export default { stickerDir, listStickers, findSticker, catalogText, saveStickerFromUrl, stickerStats, refreshFromPanel };
