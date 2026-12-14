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

export default { stickerDir, listStickers, findSticker, catalogText };
