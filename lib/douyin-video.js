/**
 * lib/douyin-video.js —— 抖音私信视频：抓直链 → 下载 → video2agent 读字幕（2026-12-14）
 *
 * 背景：私信里的视频是 MessageItemShareAwemecontainer 卡片，DOM 只有封面+作者。
 * 已验证的取法：
 *   1. CDP 点 playIcon → 浏览器发 Range 请求去 douyinvod.com（视频直链）
 *   2. 在 CDP Network.requestWillBeSent 里抓那条 URL（带签名，约 550 字）
 *   3. Node fetch 带 referer 直接下载整段 mp4（实测 31.6MB / 4分26秒）
 *   4. 调 video2agent CLI（python -m video2agent ingest --json <mp4>）→ 拿到硬字幕 transcript
 *
 * 依赖：python -m video2agent 已装（pip install video2agent），ffmpeg/ffprobe 可用。
 *       CLI 路径记录在 ~/.video2agent/tools/ffmpeg.json 的 cli.python。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { connectCdp, resolveDouyinPort } from './douyin-dm.js';

function videoHome() {
  return process.env.VIDEO2AGENT_HOME || path.join(os.homedir(), '.video2agent');
}

/** 从托管记录找 python（没有就试常见位置）。 */
export function resolvePython() {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(videoHome(), 'tools', 'ffmpeg.json'), 'utf8'));
    if (rec && rec.cli && typeof rec.cli.python === 'string' && fs.existsSync(rec.cli.python)) return rec.cli.python;
  } catch (e) {}
  const cand = path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
  if (fs.existsSync(cand)) return cand;
  return 'python';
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

function runCli(args, timeoutMs) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: os.homedir(), USERPROFILE: os.homedir() };
    const child = spawn(resolvePython(), ['-m', 'video2agent', ...args], { windowsHide: true, env });
    let out = '';
    let err = '';
    let done = false;
    const timer = setTimeout(() => { if (done !== true) { done = true; try { child.kill(); } catch (e) {} resolve({ ok: false, why: 'timeout', out: out, err: err }); } }, timeoutMs || 240000);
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

/** 调 video2agent ingest 读字幕。**必须 detach**：长任务若跟着调用方进程走，
 *  调用方一旦超时/退出，worker 就被杀（实测 E_WORKER_LOST）。所以提交后轮询，不 --wait。 */
export async function ingestAndDigest(filePath, timeoutMs) {
  const t0 = Date.now();
  const budget = Number(timeoutMs) || 300000;
  const sub = await runCli(['ingest', '--json', '--detach', filePath], 60000);
  const info = parseJsonOut(sub.out);
  let vid = info && (info.video_id || (info.job && info.job.video_id));
  let jobId = info && (info.job_id || (info.job && info.job.id));
  // 轮询：用 list 查 status，直到 ready 或超时
  while (Date.now() - t0 < budget) {
    await new Promise((r) => setTimeout(r, 5000));
    const l = await runCli(['list', '--json'], 30000);
    const lj = parseJsonOut(l.out);
    const videos = (lj && lj.videos) || [];
    const hit = videos.find((v) => (vid && v.id === vid) || (jobId && v.id === vid) || (filePath && String(v.title||'').includes(String(filePath).split(/[\\/]/).pop().replace(/\.mp4$/,''))));
    if (hit) {
      if (!vid) vid = hit.id;
      if (hit.status === 'ready') break;
      if (hit.status === 'failed') return { ok: false, why: 'ingest-failed' };
    }
  }
  if (!vid) return { ok: false, why: 'no-video-id', out: sub.out.slice(-300), err: sub.err.slice(-300) };
  const d = await runCli(['digest', '--json', '--max-chars', '4000', vid], 120000);
  const digest = parseJsonOut(d.out);
  if (!digest) return { ok: false, why: 'no-digest', videoId: vid };
  return { ok: true, videoId: vid, digest: digest, durationMs: digest.duration_ms };
}

/** 把 digest 压成给 AI 用的短文本（字幕按时间码，最多 N 行）。 */
export function digestToText(digest, maxLines) {
  if (!digest) return '';
  const t = Array.isArray(digest.transcript) ? digest.transcript : [];
  const lines = t.slice(0, maxLines || 60);
  const head = '视频时长 ' + String(digest.duration || '') + '，共 ' + t.length + ' 行字幕：';
  return head + '\n' + lines.join('\n');
}

export default { resolvePython, fetchVideoFile, ingestAndDigest, digestToText };
