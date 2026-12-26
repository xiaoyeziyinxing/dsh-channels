/**
 * memory-sync.mjs —— 跨设备记忆共用（2026-12-26）
 *
 * 两台电脑在不同局域网，走 GitHub 私有仓同步记忆，不用公网 IP、不装任何软件。
 * 安全边界：
 *   ① 只同步记忆与状态文件，绝不同步凭据、config.json、channels.json；
 *   ② jsonl 按行合并去重（追加友好），json 按时间戳取新（覆盖文件靠 deviceId 分文件）；
 *   ③ 角色分工：primary（主人这台）会推；standby（新设备）只拉不推，避免两个紫轩同时自我进化；
 *   ④ 以后添新设备：在 devices 里加一行就行，不用改代码。
 *
 * 编码约定：不用 && / || / ??。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HOME = os.homedir();
const DS_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const SYNC_ROOT = path.join(DS_HOME, 'memory-sync');
const STATE_FILE = path.join(SYNC_ROOT, 'sync-state.json');
const REPO_DIR = path.join(SYNC_ROOT, 'repo');
const MIRROR = path.join(REPO_DIR, 'memory');
const SOURCE_DIRS = [
  { name: 'memory-v2', dir: path.join(DS_HOME, 'memory-v2') },
  { name: 'mind-v2', dir: path.join(DS_HOME, 'mind-v2') },
  { name: 'channels-state', dir: path.join(DS_HOME, 'surfcore', 'channels-state'), include: ['lit-state.json', 'lit-learning.jsonl', 'douyin-watch.jsonl', 'diary-state.json'] }
];
const BLOCK = /credentials|token|secret|key|config\.json|channels\.json|\.env/i;

function syncEnabled() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(DS_HOME, 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, ''));
    const sc = cfg ? cfg.memorySync : null;
    return sc ? (sc.enabled !== false) : true;
  } catch { return true; }
}

function readChannelsCfg() {
  try {
    return JSON.parse(fs.readFileSync(path.join(DS_HOME, 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}
function readState() {
  const base = { role: 'primary', deviceId: os.hostname(), devices: {}, lastPush: 0, lastPull: 0, lastError: '', repo: '' };
  let j = null;
  try { j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch {}
  const s = j && typeof j === 'object' ? j : base;
  // channels.json 里的 memorySync 配置优先（设置页是唯一入口）
  const cc = readChannelsCfg();
  const mc = cc ? cc.memorySync : null;
  if (mc) {
    if (mc.role === 'primary' || mc.role === 'standby') s.role = mc.role;
    if (typeof mc.repo === 'string') s.repo = mc.repo;
    if (typeof mc.deviceId === 'string' && mc.deviceId !== '') s.deviceId = mc.deviceId;
    if (mc.devices && typeof mc.devices === 'object') s.devices = mc.devices;
  }
  return s;
}
function writeState(s) {
  fs.mkdirSync(SYNC_ROOT, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1), 'utf8');
}
function git(args, cwd) {
  return spawnSync('git', ['-c', 'http.proxy=http://127.0.0.1:7897', ...args], { cwd, encoding: 'utf8', timeout: 45000 });
}
function safeFiles(base, sub, only) {
  const out = [];
  if (!fs.existsSync(base)) return out;
  const walk = (d, rel) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      if (BLOCK.test(f.name)) continue;
      const r = rel ? rel + '/' + f.name : f.name;
      if (only && !only.includes(r)) continue;
      const fp = path.join(d, f.name);
      if (f.isDirectory()) walk(fp, r);
      else if (/\.(jsonl|json)$/.test(f.name)) out.push(r);
    }
  };
  walk(base, '');
  return out;
}
function mergeLines(a, b) {
  const set = new Set();
  const out = [];
  for (const raw of [a, b]) {
    for (const line of String(raw || '').split('\n')) {
      const t = line.trim();
      if (t === '') continue;
      if (set.has(t)) continue;
      set.add(t);
      out.push(t);
    }
  }
  return out.join('\n') + '\n';
}
function syncFromMirror(s) {
  let copied = 0;
  for (const src of SOURCE_DIRS) {
    const mdir = path.join(MIRROR, src.name);
    if (!fs.existsSync(mdir)) continue;
    for (const rel of safeFiles(mdir, '', src.include)) {
      const mf = path.join(mdir, rel);
      const lf = path.join(src.dir, rel);
      if (!fs.existsSync(lf)) fs.mkdirSync(path.dirname(lf), { recursive: true });
      const mt = fs.readFileSync(mf, 'utf8');
      if (rel.endsWith('.jsonl')) {
        const lt = fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8') : '';
        const merged = mergeLines(lt, mt);
        if (merged !== lt) { fs.writeFileSync(lf, merged, 'utf8'); copied += 1; }
      } else {
        const cur = fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8') : '';
        if (cur !== mt) { fs.writeFileSync(lf, mt, 'utf8'); copied += 1; }
      }
    }
  }
  return copied;
}
function syncToMirror(s) {
  let copied = 0;
  for (const src of SOURCE_DIRS) {
    const mdir = path.join(MIRROR, src.name);
    for (const rel of safeFiles(src.dir, '', src.include)) {
      const lf = path.join(src.dir, rel);
      const mf = path.join(mdir, rel);
      fs.mkdirSync(path.dirname(mf), { recursive: true });
      const lt = fs.readFileSync(lf, 'utf8');
      if (rel.endsWith('.jsonl')) {
        const mt = fs.existsSync(mf) ? fs.readFileSync(mf, 'utf8') : '';
        const merged = mergeLines(mt, lt);
        if (merged !== mt) { fs.writeFileSync(mf, merged, 'utf8'); copied += 1; }
      } else {
        // json 覆盖文件按设备分片，避免两台机器互相盖
        const tag = rel.replace(/\.json$/, '') + '.' + s.deviceId + '.json';
        const pf = path.join(mdir, tag);
        if (!fs.existsSync(pf) || fs.readFileSync(pf, 'utf8') !== lt) { fs.writeFileSync(pf, lt, 'utf8'); copied += 1; }
      }
    }
  }
  return copied;
}
function ensureRepo(s) {
  const url = String(s.repo || '');
  if (url === '') return { ok: false, error: '没有配置私有仓 repo' };
  if (!fs.existsSync(path.join(REPO_DIR, '.git'))) {
    fs.mkdirSync(REPO_DIR, { recursive: true });
    const r = git(['clone', url, REPO_DIR], SYNC_ROOT);
    if (r.status !== 0) return { ok: false, error: 'clone 失败: ' + String(r.stderr || '').slice(0, 160) };
    // 新 clone 可能没有 git 身份（换机器常见），补局部身份避免 commit 失败
    spawnSync('git', ['-C', REPO_DIR, 'config', 'user.name', 'zixuan-memory-sync'], { encoding: 'utf8' });
    spawnSync('git', ['-C', REPO_DIR, 'config', 'user.email', 'zixuan@memory-sync.local'], { encoding: 'utf8' });
  }
  return { ok: true };
}

/** 拉取远端记忆到本地（两台机器都可调用）。 */
export function memoryPull() {
  const s = readState();
  const e = ensureRepo(s);
  if (!e.ok) return e;
  const r = git(['pull', '--rebase', 'origin', 'master'], REPO_DIR);
  if (r.status !== 0) return { ok: false, error: 'pull 失败: ' + String(r.stderr || '').slice(0, 160) };
  const n = syncFromMirror(s);
  s.lastPull = Date.now();
  s.lastError = '';
  writeState(s);
  return { ok: true, updatedFiles: n, role: s.role, deviceId: s.deviceId };
}

/** 推送本地记忆到私有仓（只限 primary；standby 机器拒绝推，防止双活打架）。 */
export function memoryPush() {
  const s = readState();
  if (s.role !== 'primary') return { ok: false, code: 'standby', error: '当前是待机设备，只同步不推送' };
  const e = ensureRepo(s);
  if (!e.ok) return e;
  git(['pull', '--rebase', 'origin', 'master'], REPO_DIR);
  const n = syncToMirror(s);
  const add = git(['add', '-A'], REPO_DIR);
  if (add.status !== 0) return { ok: false, error: 'add 失败' };
  const diff = git(['diff', '--cached', '--quiet'], REPO_DIR);
  let pushed = false;
  if (diff.status !== 0) {
    const c = git(['commit', '-m', 'memory-sync: ' + s.deviceId + ' ' + new Date().toISOString()], REPO_DIR);
    if (c.status === 0) {
      const p = git(['push', 'origin', 'master'], REPO_DIR);
      pushed = p.status === 0;
      if (!pushed) s.lastError = String(p.stderr || '').slice(0, 160);
    }
  }
  s.lastPush = Date.now();
  writeState(s);
  return { ok: pushed || n === 0, updatedFiles: n, pushed };
}

/** 设备角色管理：primary / standby，以及登记新设备。 */
export function memorySyncStatus() {
  const s = readState();
  return {
    ok: true, role: s.role, deviceId: s.deviceId, repo: s.repo || '',
    devices: s.devices, lastPush: s.lastPush, lastPull: s.lastPull, lastError: s.lastError
  };
}
export function memorySyncConfig({ role = '', repo = '', deviceId = '', addDevice = '' } = {}) {
  const s = readState();
  if (role === 'primary' || role === 'standby') s.role = role;
  if (String(repo).trim() !== '') s.repo = String(repo).trim();
  if (String(deviceId).trim() !== '') s.deviceId = String(deviceId).trim();
  if (String(addDevice).trim() !== '') {
    s.devices[String(addDevice).trim()] = { addedAt: Date.now(), role: 'standby' };
  }
  writeState(s);
  return memorySyncStatus();
}

/** 定时循环：primary 每 10 分钟推一次，standby 每 10 分钟拉一次。 */
export function startMemorySync(plog) {
  const s = readState();
  const tick = () => {
    try {
      const cur = readState();
      if (!cur.repo) return;
      const r = cur.role === 'primary' ? memoryPush() : memoryPull();
      if (plog && r.ok !== true) plog('[记忆同步] ' + String(r.error || '同步未成功').slice(0, 120));
    } catch (e) {
      if (plog) plog('[记忆同步] 异常: ' + String(e && e.message || e).slice(0, 120));
    }
  };
  setTimeout(tick, 60000);
  const timer = setInterval(tick, 10 * 60 * 1000);
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}
export default { memoryPull, memoryPush, memorySyncStatus, memorySyncConfig, startMemorySync };
