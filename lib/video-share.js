/**
 * lib/video-share.js —— 刷到好视频主动分享给主人（2026-12-18）
 *
 * 抖音：复用 douyin-feed 的选片结果（title/share_url/aweme）；
 * B站 ：复用 bili API 的 feedPopular（拿 bvid/title/作者）。
 * 发送：走 QQ 桥接 sendReportReply 发纯文字给主人（安静时段由桥接/调度自然约束）。
 *
 * 开关（channels.json 顶层 videoShare 段）：
 *   { enabled:false, douyin:false, bili:false, perDay:3, intervalMinutes:120 }
 * 默认全关；主人可在设置页打开。
 *
 * 注：抖音主人偏好「直接分享视频、别发链接」。这里先发「标题 + @作者 + 分享口令/链接」，
 * 手机抖音能识别口令打开；真正的作品卡片(aweType 800)受视频页验证码限制，暂不强求。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function homeDir() { return os.homedir(); }
function readChannels() {
  try { return JSON.parse(fs.readFileSync(path.join(homeDir(), '.dsh', 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return {}; }
}
function nowDateKey() {
  const d = new Date();
  return String(d.getFullYear()) + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function shareConfig() {
  const cfg = readChannels();
  const raw = cfg.videoShare && typeof cfg.videoShare === 'object' ? cfg.videoShare : {};
  return {
    enabled: raw.enabled === true,
    douyin: raw.douyin === true,
    bili: raw.bili === true,
    perDay: Number(raw.perDay) > 0 ? Number(raw.perDay) : 3,
    intervalMinutes: Number(raw.intervalMinutes) > 0 ? Number(raw.intervalMinutes) : 120,
  };
}

function ownerQQ() {
  const cfg = readChannels();
  const qb = cfg.qqBridge && typeof cfg.qqBridge === 'object' ? cfg.qqBridge : {};
  const owner = qb.ownerQQ || cfg.ownerQQ || qb.owner || '';
  return String(owner).trim();
}

/** 分享去重账本（同一片不重复分享）。 */
function logPath() { return path.join(homeDir(), '.dsh', 'surfcore', 'channels-state', 'video-share.jsonl'); }
function loadLog() {
  try { return fs.readFileSync(logPath(), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean); } catch (e) { return []; }
}
function alreadyShared(key) {
  return loadLog().some((r) => r.key === key);
}
function markShared(key, platform, title) {
  try {
    fs.appendFileSync(logPath(), JSON.stringify({ at: Date.now(), key, platform, title: String(title || '').slice(0, 80) }) + '\n', 'utf8');
  } catch (e) {}
}
function todayCount() {
  const day = nowDateKey();
  return loadLog().filter((r) => String(new Date(r.at).toLocaleDateString('sv-SE')) === day).length;
}

/**
 * 分享一条视频给主人。
 * @param {object} opts { getQqBridge, log, platform:'douyin'|'bili', item:{key,title,author,url} }
 */
export async function shareOne(opts) {
  const o = opts || {};
  const cfg = shareConfig();
  if (cfg.enabled !== true) return { ok: false, why: 'disabled' };
  if (o.platform === 'douyin' && cfg.douyin !== true) return { ok: false, why: 'douyin-off' };
  if (o.platform === 'bili' && cfg.bili !== true) return { ok: false, why: 'bili-off' };
  const item = o.item || {};
  const key = String(item.key || '').trim();
  if (key === '') return { ok: false, why: 'no-key' };
  if (alreadyShared(key) === true) return { ok: false, why: 'already-shared' };
  if (todayCount() >= cfg.perDay) return { ok: false, why: 'quota' };
  const owner = ownerQQ();
  if (owner === '') return { ok: false, why: 'no-owner' };
  const getBridge = typeof o.getQqBridge === 'function' ? o.getQqBridge : null;
  if (!getBridge) return { ok: false, why: 'no-bridge' };

  const title = String(item.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const author = String(item.author || '').trim();
  const url = String(item.url || '').trim();
  const who = author !== '' ? ('@' + author) : (o.platform === 'bili' ? 'B站' : '抖音');
  const text = '刷到一个想给你看的：' + (title !== '' ? title + '（' + who + '）' : who) + (url !== '' ? '\n' + url : '');
  try {
    const bridge = getBridge(typeof o.log === 'function' ? o.log : () => {});
    const sent = await bridge.sendReportReply('private', owner, [text]);
    if (sent !== true) return { ok: false, why: 'send-failed' };
    markShared(key, o.platform, title);
    return { ok: true, text };
  } catch (e) {
    return { ok: false, why: 'error', error: String(e && e.message ? e.message : e).slice(0, 120) };
  }
}

/** 状态视图（设置页/工具用）。 */
export function shareStatus() {
  const cfg = shareConfig();
  return { ...cfg, today: todayCount(), total: loadLog().length };
}

export default { shareConfig, shareOne, shareStatus };
