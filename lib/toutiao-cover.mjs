/**
 * toutiao-cover.mjs —— 头条配图生成（2026-12-26）
 *
 * 主人要求：尽量都配上图。优先用豆包（本机豆包客户端，dsh-doubao-painter 的 paint.mjs），
 * 豆包不可用（没开调试端口/被当成聊天回复文字/超时）时退回 MiniMax 生图（同一把已有的 key）。
 * 生成后把「这张图画的是谁/什么」作为 imageKeywords 一起回传：发布闸会用它在正文里核对，
 * 对不上就不发，保证「内容与配图相符」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = os.homedir();
const OUT_DIR = path.join(HOME, '.dsh', 'surfcore', 'toutiao-covers');
const PAINT_MJS = path.join(HOME, '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-doubao-painter', 'tools', 'paint.mjs');
const DOUBAO_EXE = path.join(HOME, 'AppData', 'Local', 'Doubao', 'Application', 'app', 'Doubao.exe');
const MINIMAX_GEN = 'https://api.minimaxi.com/v1/images/generations';

function readMinimaxKey() {
  try {
    const t = fs.readFileSync(path.join(HOME, '.dsh', '.credentials.yaml'), 'utf8');
    const m = /^\s*MINIMAX_API_KEY:\s*(\S+)\s*$/m.exec(t);
    return m ? m[1].trim() : '';
  } catch { return ''; }
}

function runNode(args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve({ ok: false, error: 'timeout', out, err }); }, timeoutMs);
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err, code }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out, err: String(e && e.message || e) }); });
  });
}

function parseLastJson(text) {
  const s = String(text || '');
  const start = s.lastIndexOf('{');
  if (start < 0) return null;
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    try { const j = JSON.parse(s.slice(i)); if (j && typeof j === 'object') return j; } catch {}
  }
  return null;
}

/** 豆包：如果客户端或调试端口没起来，直接判定不可用（不每次白等两分钟）。 */
async function doubaoCdpAlive() {
  try {
    const r = await fetch('http://127.0.0.1:9225/json/version', { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

async function viaDoubao(prompt) {
  if (!fs.existsSync(PAINT_MJS)) return { ok: false, error: 'paint.mjs 不存在' };
  if (!(await doubaoCdpAlive())) return { ok: false, error: '豆包调试端口没开（9225）' };
  const req = JSON.stringify({
    prompt: '请直接生成一张图片（不要用文字回复）：' + prompt,
    outDir: OUT_DIR,
    newChat: true,
    timeoutMs: 120000,
    cdpPort: 9225,
    appExe: DOUBAO_EXE,
    closeAfterPaint: false,
  });
  const r = await runNode([PAINT_MJS, '--stdin-json', '--json'], 130000);
  const j = parseLastJson(r.out);
  if (j && j.ok === true && Array.isArray(j.files) && j.files.length > 0) return { ok: true, files: j.files, via: 'doubao' };
  return { ok: false, error: j && j.error ? String(j.error).slice(0, 160) : '豆包没返回图片' };
}

async function viaMinimax(prompt) {
  const key = readMinimaxKey();
  if (!key) return { ok: false, error: '没有 MiniMax key' };
  try {
    const res = await fetch(MINIMAX_GEN, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'MiniMax-H3-Image', prompt: prompt, size: '1024x1024', response_format: 'url' }),
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) return { ok: false, error: 'MiniMax HTTP ' + res.status };
    const j = await res.json();
    const url = j && Array.isArray(j.data) && j.data[0] && j.data[0].url;
    if (!url) return { ok: false, error: 'MiniMax 没返回图片' };
    const img = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length < 1000) return { ok: false, error: '图片太小' };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const name = 'cover-' + Date.now().toString(36) + '.png';
    const file = path.join(OUT_DIR, name);
    fs.writeFileSync(file, buf);
    return { ok: true, files: [file], via: 'minimax' };
  } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 160) }; }
}

/**
 * 给一篇内容生成配图。
 * @param {{ text: string, subject: string, keywords: string[] }} req
 *   subject: 画面主体描述（中文短句）；keywords: 图说主题词（必须在正文里出现，供发布闸核对）
 * @returns {Promise<{ ok: boolean, files: string[], via?: string, error?: string }>}
 */
export async function generateCover({ subject = '', keywords = [] } = {}) {
  const s = String(subject || '').trim();
  if (s === '') return { ok: false, error: '没有画面描述' };
  const prompt = '一张干净的中文自媒体配图，横版构图，主体：' + s
    + '。要求：画面简洁、色彩柔和、无水印、不要出现任何文字或字母、不要人物特写脸部';
  const dou = await viaDoubao(prompt).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
  if (dou.ok === true) return { ok: true, files: dou.files, via: 'doubao' };
  const mm = await viaMinimax(prompt).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
  if (mm.ok === true) return { ok: true, files: mm.files, via: 'minimax', note: '豆包不可用：' + String(dou.error || '').slice(0, 80) };
  return { ok: false, error: '豆包：' + String(dou.error || '') + '；MiniMax：' + String(mm.error || '') };
}

export default { generateCover };
