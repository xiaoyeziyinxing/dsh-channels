/**
 * meme-gen.mjs —— 紫轩自己生成表情包（2026-12-20）
 * 走 MiniMax-H3-Image 国内端点；key 从 ~/.dsh/.credentials.yaml 的 refs.MINIMAX_API_KEY 读（取完即用，不落盘）。
 * 生成后下载到 douyin-stickers/qq-gen/，返回本地路径，供 QQ 桥当图片发。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const API = 'https://api.minimaxi.com/v1/images/generations';
const OUT_DIR = path.join(HOME, '.dsh', 'surfcore', 'douyin-stickers', 'qq-gen');

function readKey() {
  const f = path.join(HOME, '.dsh', '.credentials.yaml');
  const t = fs.readFileSync(f, 'utf8');
  const m = /^\s*MINIMAX_API_KEY:\s*(\S+)\s*$/m.exec(t);
  return m ? m[1].trim() : '';
}

// 紫轩形象锚点：蓝紫头发小鲸鱼女孩，让生成图保持像她自己
const PERSONA = '一个蓝紫色头发的Q版小鲸鱼女孩，可爱、嘴硬表情，简洁描边表情包风格，纯白背景，画面里配简短中文文字';

/**
 * 生成表情包。
 * @param {string} mood 情绪/主题词（如「无语」「开心」「撒娇」）
 * @param {string} [caption] 画面文字（1~6字），默认=mood
 * @returns {Promise<{ok:boolean,path?:string,error?:string}>}
 */
export async function generateMeme(mood, caption) {
  const key = readKey();
  if (!key) return { ok: false, error: '没有 MiniMax key' };
  const word = String(caption || mood || '嗯').slice(0, 8);
  const prompt = PERSONA + '，表情主题：' + String(mood || word) + '，画面文字：' + word + '，表情包要夸张可爱、适合聊天用';
  try {
    const payload = { model: 'MiniMax-H3-Image', prompt, width: 512, height: 512, response_format: 'url' };
    const res = await fetch(API, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(180000) });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    const j = await res.json();
    const url = j && Array.isArray(j.data) && j.data[0] && j.data[0].url;
    if (!url) return { ok: false, error: '接口没返回图片' };
    const img = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length < 1000) return { ok: false, error: '图片太小' };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    // 2026-12-20：按真实字节选扩展名——MiniMax 返回的是 JPEG，之前一律存 .png 导致读图/发送认错格式。
    let ext = '.png';
    if (buf[0] === 0xff && buf[1] === 0xd8) ext = '.jpg';
    else if (buf.slice(0, 4).toString('latin1') === 'RIFF') ext = '.webp';
    const name = 'gen-' + Date.now().toString(36) + '-' + word.replace(/[^\w\u4e00-\u9fa5]/g, '') + ext;
    const out = path.join(OUT_DIR, name);
    fs.writeFileSync(out, buf);
    return { ok: true, path: out };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 120) };
  }
}
