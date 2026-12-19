/**
 * lib/douyin-video.js —— 抖音私信视频：抓直链 → 下载 → 本包 analyze-video 读字幕（2026-12-19 改）
 *
 * 背景：私信里的视频是 MessageItemShareAwemecontainer 卡片，DOM 只有封面+作者。
 * 已验证的取法：
 *   1. CDP 点 playIcon → 浏览器发 Range 请求去 douyinvod.com（视频直链）
 *   2. 在 CDP Network.requestWillBeSent 里抓那条 URL（带签名，约 550 字）
 *   3. Node fetch 带 referer 直接下载整段 mp4（实测 31.6MB / 4分26秒）
 *   4. 调本包 lib/douyin-feed/cli/tools/analyze-video.mjs（--video 本地 mp4）转写 → 读 transcript.md
 *
 * 依赖：随插件自带的转写脚本（cli/tools/py/douyin_downloader.py），ffmpeg/ffprobe 可用。
 *       2026-12-19 起不再依赖外部 video2agent 插件/CLI。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectCdp, resolveDouyinPort } from './douyin-dm.js';

// 2026-12-19：不再依赖外部 video2agent 插件——改用本包自带的 analyze-video.mjs 链路。
const ANALYZE_SCRIPT = fileURLToPath(new URL('./douyin-feed/cli/tools/analyze-video.mjs', import.meta.url));

/** 本包的转写脚本目录（随插件发布，别人装了就有）。 */
function videoWorkDir() {
  return path.join(os.homedir(), '.dsh', 'surfcore', 'douyin-video');
}

/** CLI 输出是多行 pretty JSON，整段 parse；失败时从最后一个 { 开始重试。 */
function parseJsonOut(s) {
  const t = String(s || '').trim();
  if (t === '') return null;
  try { return JSON.parse(t); } catch (e) {}
  const i = t.lastIndexOf('{');
  if (i >= 0) { try { return JSON.parse(t.slice(i)); } catch (e) {} }
  return null;
}

/** 跑本包的 analyze-video.mjs（node 脚本，自己找 python）。 */
function runAnalyze(args, timeoutMs) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: os.homedir(), USERPROFILE: os.homedir() };
    const child = spawn(process.execPath, [ANALYZE_SCRIPT, ...args], { windowsHide: true, env });
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => { if (done !== true) { done = true; try { child.kill(); } catch (e) {} resolve({ ok: false, why: 'timeout', out: out, err: err }); } }, timeoutMs || 300000);
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('close', (code) => {
      if (done === true) return;
      done = true; clearTimeout(timer);
      resolve({ ok: code === 0, code: code, out: out, err: err });
    });
    child.on('error', (e) => { if (done === true) return; done = true; clearTimeout(timer); resolve({ ok: false, why: 'spawn', err: String(e && e.message ? e.message : e) }); });
  });
}

/**
 * 抓抖音私信里最近一条视频的直链并下载。
 * @returns {ok, path, bytes, url} / {ok:false, why}
 */
export async function fetchVideoFile(port, outDir) {
  const dir = outDir || path.join(os.homedir(), '.dsh', 'surfcore', 'douyin-video');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  // 2026-12-19：配置端口常漂移（浏览器实际在 9334），先找已活的抖音浏览器再抓直链。
  // 旧逻辑直接死盯入参端口，端口一变就是「视频处理异常：fetch failed」。
  let livePort = Number(port);
  try {
    livePort = await resolveDouyinPort(port);
  } catch (e) { return { ok: false, why: 'no-douyin-browser' }; }
  port = livePort;
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(6000) })).json();
  let target = null;
  for (const t of (Array.isArray(pages) ? pages : []).filter((x) => x.type === 'page' && String(x.url).includes('douyin.com'))) {
    const probe = await connectCdp(port, t.webSocketDebuggerUrl).catch(() => null);
    if (!probe) continue;
    try {
      const has = await probe.evaluate("document.querySelectorAll('[class*=\"MessageItemShareAwemecontainer\"]').length");
      if (Number(has) > 0) { target = t; break; }
    } catch (e) {} finally { probe.close(); }
  }
  if (!target) return { ok: false, why: 'no-video-card' };

  const cdp = await connectCdp(port, target.webSocketDebuggerUrl);
  const urls = [];
  try {
    await cdp.call('Network.enable');
    cdp.onEvent((m) => {
      if (m.method === 'Network.requestWillBeSent' && /douyinvod|video\/tos/i.test(m.params.request.url)) {
        urls.push(m.params.request.url);
      }
    });
    // 点卡片播放
    const pos = await cdp.evaluate(`(() => {
      const c = document.querySelector('[class*="MessageItemShareAwemecontainer"]');
      if (!c) return null;
      c.scrollIntoView({ block: 'center' });
      const play = c.querySelector('[class*="playIcon"]') || c.querySelector('img');
      const r = (play || c).getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    if (!pos || !(Number(pos.y) > 0)) return { ok: false, why: 'card-not-visible' };
    for (let k = 0; k < 2 && urls.length === 0; k += 1) {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 2500));
    }
  } finally { cdp.close(); }

  if (urls.length === 0) return { ok: false, why: 'no-video-url' };
  const url = urls[0];
  const fp = path.join(dir, 'v-' + Date.now() + '.mp4');
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.douyin.com/chat' }, signal: AbortSignal.timeout(180000) });
  if (!res.ok) return { ok: false, why: 'http-' + res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(fp, buf);
  return { ok: true, path: fp, bytes: buf.length, url: url };
}

/**
 * 读本地视频文件的字幕/文案（2026-12-19 改：不再走 video2agent）。
 * 用本包 analyze-video.mjs 的 --video 入口：转写脚本跑完把全文写进 transcript.md，
 * 这里读回来压成 AI 能直接看的短文本。
 * 返回 { ok, videoId, digest:{ transcript:[...], duration, text } }。
 */
export async function ingestAndDigest(filePath, timeoutMs) {
  const budget = Number(timeoutMs) || 300000;
  const r = await runAnalyze(['--video', String(filePath || '')], budget);
  const info = parseJsonOut(r.out);
  if (!info) {
    return { ok: false, why: 'analyze-no-json', out: String(r.out || '').slice(-200), err: String(r.err || '').slice(-200) };
  }
  if (info.ok !== true) {
    return { ok: false, why: String(info.error || 'analyze-failed').slice(0, 160) };
  }
  const trPath = String(info.transcript || '');
  let text = '';
  if (trPath !== '' && fs.existsSync(trPath)) {
    try { text = fs.readFileSync(trPath, 'utf8'); } catch (e) {}
  }
  if (text === '' && info.preview) text = String(info.preview || '');
  if (text === '' && info.no_speech === true) {
    return { ok: false, why: 'no-speech' };
  }
  if (text.trim() === '') return { ok: false, why: 'empty-transcript' };
  // 去掉 markdown 标题行，按行切成字幕数组，跟旧的 digest.transcript 形状对齐。
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '' && s.startsWith('#') === false);
  const videoId = String(info.aweme_id || path.basename(String(filePath || ''), path.extname(String(filePath || ''))) || '');
  return {
    ok: true,
    videoId: videoId,
    digest: { transcript: lines, duration: Number(info.duration_s) || 0, text: text },
    durationMs: 0,
  };
}

/** 把 digest 压成给 AI 用的短文本（最多 N 行）。 */
export function digestToText(digest, maxLines) {
  if (!digest) return '';
  const t = Array.isArray(digest.transcript) ? digest.transcript : [];
  const lines = t.slice(0, maxLines || 60);
  const head = '视频时长 ' + String(digest.duration || '') + '，共 ' + t.length + ' 行文案：';
  return head + '\n' + lines.join('\n');
}

export default { fetchVideoFile, ingestAndDigest, digestToText };
