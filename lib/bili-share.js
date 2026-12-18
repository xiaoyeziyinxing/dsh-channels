/**
 * lib/bili-share.js —— B站推荐流好视频主动分享给主人（2026-12-18）
 * 开关 channels.json videoShare.bili（总开关 videoShare.enabled 也要开）。
 * 复用 bili api.feedPopular 拿标题/UP/bvid，走 QQ 桥接发文字给主人。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { feedPopular } from './bili/api.js';
import { shareOne, shareConfig } from './video-share.js';

function homeDir() { return os.homedir(); }
function readChannels() {
  try { return JSON.parse(fs.readFileSync(path.join(homeDir(), '.dsh', 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return {}; }
}
function credFile() {
  const cfg = readChannels();
  const ch = cfg.channels && cfg.channels.bili ? cfg.channels.bili : {};
  return String(ch.credFile || '').trim();
}

/** 拉一条 B站推荐视频，分享给主人。 */
export async function shareOneBili(opts) {
  const o = opts || {};
  const cfg = shareConfig();
  if (cfg.enabled !== true || cfg.bili !== true) return { ok: false, why: 'disabled' };
  const cf = credFile();
  if (cf === '') return { ok: false, why: 'no-cred' };
  let feed = null;
  try { feed = await feedPopular(cf, { pageSize: 20 }); } catch (e) { return { ok: false, why: 'feed-error' }; }
  if (!feed || feed.ok !== true || !Array.isArray(feed.items) || feed.items.length === 0) return { ok: false, why: 'no-items' };
  // 取第一条还没分享过的
  for (const it of feed.items) {
    const bvid = String(it.bvid || '').trim();
    if (bvid === '') continue;
    const title = String(it.title || '').replace(/&[a-z]+;/g, ' ').trim();
    const author = String(it.owner && it.owner.name ? it.owner.name : (it.author || '')).trim();
    const url = 'https://www.bilibili.com/video/' + bvid;
    const r = await shareOne({
      getQqBridge: o.getQqBridge, log: o.log, platform: 'bili',
      item: { key: 'bili-' + bvid, title, author, url },
    });
    if (r.ok === true) return r;
    if (r.why === 'quota') return r;
  }
  return { ok: false, why: 'all-shared' };
}

/** 定时分享：每 intervalMinutes 一轮，默认 120 分钟。 */
export function startBiliShare(log, opts) {
  const o = opts || {};
  const cfg = shareConfig();
  if (cfg.enabled !== true || cfg.bili !== true) return () => {};
  const ms = Math.max(5, cfg.intervalMinutes) * 60000;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await shareOneBili({ getQqBridge: o.getQqBridge, log });
      if (r.ok === true && typeof log === 'function') log('视频分享(B站)：已发给主人');
    } catch (e) { if (typeof log === 'function') log('视频分享(B站)失败：' + String(e && e.message ? e.message : e).slice(0, 80)); }
    finally { busy = false; }
  }, ms);
  return () => clearInterval(timer);
}

export default { shareOneBili, startBiliShare };
