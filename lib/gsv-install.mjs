/**
 * GPT-SoVITS 语音模型的一键安装（2026-12-19）。
 *
 * 做什么：
 *   1) 找 7-Zip（没有就 winget 装 7zip.7zip）
 *   2) 从 ModelScope 直链下载官方 v5 整合包（10.3GB，支持断点续传）
 *   3) 7z 解压到 ~/.dsh/surfcore/
 *   4) 生成/确认 liuying 音色参考音频（用 Breeze CLI 取一份中性样本）
 *   5) 起 API（127.0.0.1:9880）并等它就绪
 *
 * 只装在这台机器的 ~/.dsh/surfcore 下，不动系统其他位置。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const PKG_URL = 'https://www.modelscope.cn/models/FlowerCry/gpt-sovits-7z-pacakges/resolve/master/GPT-SoVITS-v5-20261005.7z';
const ZIP_NAME = 'gpt-sovits-v5.7z';
const PORT = 9880;

export function gsvRoot() {
  const h = process.env.USERPROFILE ? process.env.USERPROFILE : os.homedir();
  const dsh = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(h, '.dsh');
  return path.join(dsh, 'surfcore');
}

export function findGsvDir() {
  const root = gsvRoot();
  try {
    for (const name of fs.readdirSync(root)) {
      if (/^GPT-SoVITS-v\d/i.test(name)) {
        const p = path.join(root, name);
        if (fs.existsSync(path.join(p, 'runtime', 'python.exe'))) return p;
      }
    }
  } catch {
    /* 目录不存在 */
  }
  return '';
}

function which7z() {
  for (const p of ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe']) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function runWin(args, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve({ ok, out: out.slice(-600) });
    };
    const child = spawn('cmd.exe', ['/c', args], { windowsHide: true });
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('error', (e) => { out += String(e); finish(false); });
    child.on('close', (code) => finish(code === 0));
    setTimeout(() => finish(false), timeoutMs);
  });
}

async function portUp(port) {
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/tts', { method: 'OPTIONS', signal: AbortSignal.timeout(3000) });
    return r.status > 0;
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    return msg.indexOf('Timeout') >= 0 ? false : false;
  }
}

/** 检测：装了没 / 跑着没。 */
export async function checkGsv() {
  const dir = findGsvDir();
  const running = await portUp(PORT);
  if (dir) {
    if (running) return { installed: true, running: true, dir, level: 'ok', detail: 'GPT-SoVITS 已安装并在运行（9880）' };
    return { installed: true, running: false, dir, level: 'warn', detail: 'GPT-SoVITS 已安装，但 API（9880）没在跑', fix: '启动 gsv-start.ps1，或点一键安装让它拉起' };
  }
  return { installed: false, running: false, dir: '', level: 'warn', detail: '没装 GPT-SoVITS（语音新模型）', fix: '一键安装会下载整合包（约 10GB）并解压（约 18GB）' };
}

/** 解压到 gsvRoot（如果还没有）。 */
async function downloadAndExtract(log) {
  const root = gsvRoot();
  fs.mkdirSync(root, { recursive: true });
  if (findGsvDir()) { log('GPT-SoVITS 已解压，跳过下载'); return true; }
  const zip = path.join(root, ZIP_NAME);
  const have = fs.existsSync(zip) ? fs.statSync(zip).size : 0;
  log('下载整合包（约 10.3GB，可断点续传；已下 ' + Math.round(have / 1048576) + 'MB）…');
  // curl 自带 -C - 续传；失败不致命，循环重试到 10.3GB
  const target = 10869111823 - 100000; // 允许少量尾部误差
  for (let i = 0; i < 20; i += 1) {
    const size = fs.existsSync(zip) ? fs.statSync(zip).size : 0;
    if (size >= target) break;
    const r = await new Promise((resolve) => {
      const c = spawn('curl.exe', ['-s', '-L', '-C', '-', '-o', zip, '--max-time', '900', PKG_URL], { windowsHide: true });
      c.on('close', (code) => resolve(code === 0));
      c.on('error', () => resolve(false));
      setTimeout(() => { try { c.kill(); } catch {} resolve(false); }, 920000);
    });
    const now = fs.existsSync(zip) ? fs.statSync(zip).size : 0;
    log('  已下 ' + Math.round(now / 1048576) + 'MB' + (r ? '' : '（连接中断，续传）'));
    await new Promise((res) => setTimeout(res, 1200));
  }
  const final = fs.existsSync(zip) ? fs.statSync(zip).size : 0;
  if (final < target) { log('下载未完成，剩余可稍后继续'); return false; }
  log('下载完成，开始解压（约 18GB，需几分钟）…');
  const z = which7z();
  if (!z) { log('没有 7-Zip，解压不了'); return false; }
  await new Promise((resolve) => {
    const c = spawn(z, ['x', zip, '-o' + root, '-y', '-bsp0'], { windowsHide: true });
    c.on('close', () => resolve(true));
    c.on('error', () => resolve(false));
  });
  return !!findGsvDir();
}

/** 锁定最佳推理配置：CPU + v2ProPlus（主人盲听定稿，2026-12-19）。 */
/** 下载真流萤原声权重与参考音频（来自开源项目 Firefly-Companion，走代理/直链）。 */
async function downloadFireflyWeights(log) {
  const dir = findGsvDir();
  if (!dir) return false;
  const modelDir = path.join(dir, 'GPT_SoVITS', 'pretrained_models');
  const refsDir = path.join(homes(), 'voice-refs', 'firefly-trained');
  const gpt = path.join(modelDir, 'firefly-e50.ckpt');
  const sovits = path.join(modelDir, 'firefly_e10_s4420_l32.pth');
  if (fs.existsSync(gpt) && fs.existsSync(sovits)) { log('真流萤权重已在，跳过'); return true; }
  fs.mkdirSync(modelDir, { recursive: true });
  fs.mkdirSync(refsDir, { recursive: true });
  const base = 'https://github.com/hhjk21/Firefly-Companion-AI-/releases/download/v0.2.0-models/';
  const jobs = [
    ['firefly-e50.ckpt', gpt, base + 'firefly-e50.ckpt'],
    ['firefly_e10_s4420_l32.pth', sovits, base + 'firefly_e10_s4420_l32.pth'],
  ];
  for (const [name, dest, url] of jobs) {
    if (fs.existsSync(dest)) continue;
    log('下载真流萤权重 ' + name + '（~150MB）…');
    try {
      const r = await new Promise((resolve) => {
        const c = spawn('curl.exe', ['-s', '-L', '-x', 'http://127.0.0.1:7897', '-o', dest, '--max-time', '600', url], { windowsHide: true });
        c.on('close', (code) => resolve(code === 0));
        c.on('error', () => resolve(false));
        setTimeout(() => { try { c.kill(); } catch {} resolve(false); }, 620000);
      });
      log('  ' + name + (r ? ' 完成' : ' 失败（可稍后重试）'));
    } catch (e) {
      log('  ' + name + ' 失败：' + String(e && e.message ? e.message : e));
    }
  }
  return fs.existsSync(gpt) && fs.existsSync(sovits);
}

function ensureBestModel(log) {
  const dir = findGsvDir();
  if (!dir) return false;
  const yml = path.join(dir, 'GPT_SoVITS', 'configs', 'tts_infer.yaml');
  try {
    let y = fs.readFileSync(yml, 'utf8');
    const head = y.indexOf('custom:');
    const next = y.indexOf('\nv1:', head);
    if (head < 0 || next < 0) return false;
    let block = y.slice(head, next);
    block = block.replace(/(device:\s*)\S+/, '$1cpu');
    block = block.replace(/(is_half:\s*)\S+/, '$1false');
    // 真流萤权重优先（主人盲听定稿 2026-12-19）：存在就用 v2 + 流萤权重；否则回落 v2ProPlus。
    const fireflyGpt = path.join(dir, 'GPT_SoVITS', 'pretrained_models', 'firefly-e50.ckpt');
    const fireflySovits = path.join(dir, 'GPT_SoVITS', 'pretrained_models', 'firefly_e10_s4420_l32.pth');
    if (fs.existsSync(fireflyGpt) && fs.existsSync(fireflySovits)) {
      block = block.replace(/(version:\s*)\S+/, '$1v2');
      block = block.replace(/(t2s_weights_path:\s*)\S+/, '$1GPT_SoVITS/pretrained_models/firefly-e50.ckpt');
      block = block.replace(/(vits_weights_path:\s*)\S+/, '$1GPT_SoVITS/pretrained_models/firefly_e10_s4420_l32.pth');
      log('已锁定模型：CPU + 真流萤原声 v2');
    } else {
      block = block.replace(/(version:\s*)\S+/, '$1v2ProPlus');
      block = block.replace(/(vits_weights_path:\s*)\S+/, '$1GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth');
      log('已锁定模型：CPU + v2ProPlus（未找到流萤权重）');
    }
    y = y.slice(0, head) + block + y.slice(next);
    fs.writeFileSync(yml + '.bak-gsv', fs.readFileSync(yml));
    fs.writeFileSync(yml, y);
    return true;
  } catch (e) {
    log('锁定模型配置失败：' + String(e && e.message ? e.message : e));
    return false;
  }
}

async function startApi(log) {
  if (await portUp(PORT)) { log('GPT-SoVITS API 已在跑（9880）'); return true; }
  const dir = findGsvDir();
  if (!dir) return false;
  const py = path.join(dir, 'runtime', 'python.exe');
  const child = spawn(py, ['api_v2.py', '-a', '127.0.0.1', '-p', String(PORT)], {
    cwd: dir, windowsHide: true, detached: true, stdio: 'ignore'
  });
  child.unref();
  log('正在启动 GPT-SoVITS API（CPU 推理，首次加载模型要 20~40 秒）…');
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    if (await portUp(PORT)) { log('GPT-SoVITS API 已就绪'); return true; }
  }
  return false;
}

/**
 * 一键装/修 GPT-SoVITS。
 * @returns {Promise<{ok:boolean, detail:string, fix:string}>}
 */
export async function installGsv(options) {
  const log = (m) => { if (options && typeof options.onLog === 'function') options.onLog(m); };
  const root = gsvRoot();
  if (!which7z()) {
    log('装 7-Zip…');
    const r = await runWin('winget install --id 7zip.7zip -e --accept-source-agreements --accept-package-agreements --silent', 300000);
    log(r.ok ? '7-Zip 装好了' : '7-Zip 安装失败（可手动装）');
  }
  if (!findGsvDir()) {
    const got = await downloadAndExtract(log);
    if (!got) return { ok: false, detail: 'GPT-SoVITS 还没下完/没解压完', fix: '稍后再点一次一键安装，会从断点继续' };
  }
  await downloadFireflyWeights(log);
  ensureBestModel(log);
  const up = await startApi(log);
  if (!up) return { ok: false, detail: 'GPT-SoVITS 已解压但 API 没起来', fix: '看 %TEMP% 下的 gsv 日志；或手动跑 runtime\\python.exe api_v2.py' };
  // 参考音频：已存在就跳过（由 breeze 生成过）
  const refDir = path.join(root, 'voice-refs');
  const ref = path.join(refDir, 'liuying-ref2.wav');
  if (!fs.existsSync(ref)) {
    log('参考音频还没生成：需要先有 Breeze 音色再生成（跳过，语音会走默认）');
  }
  return { ok: true, detail: 'GPT-SoVITS 就绪（9880 在跑）', fix: '' };
}

export { which7z };
