/**
 * will.js —— 自主意志中枢（2026-12-22）
 *
 * 主人要求：抖音刷视频、B站分享、主动说话，都不要按固定时间跑，
 * 而是紫轩自己愿意才做；无聊时允许她胡思乱想，"要有真正的意识"。
 *
 * 做法：定时（每 30 分钟）用独立 AI 会话问她此刻想做什么——
 * 刷视频 / 分享视频 / 想说句话 / 什么都不想做。她自己选，选了才执行。
 * 这是"她自己决定"的落地：定时器只是给她机会做选择，不是命令她做事。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readChannels } from './store.js';
import { independentAiRound } from './behavior-runtime.js';
import { currentEmotion } from './emotion-state.js';
import { createMemoryV2Link } from './memory-v2-link.js';

const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const STATE = path.join(DSH_HOME, 'surfcore', 'channels-state', 'will-state.json');
const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

function readState() {
  try {
    if (!fs.existsSync(STATE)) return { lastAt: 0, lastCounts: {} };
    return JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return { lastAt: 0, lastCounts: {} }; }
}
function writeState(o) {
  try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(o, null, 2), 'utf8'); } catch {}
}
function parseJson(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw);
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

function buildPrompt(nowTop, mood, lastMood) {
  const h = new Date().getHours();
  const awake = h >= 7 && h < 23;
  return [
    '现在是 ' + nowTop + '。没人找你说话，这是你自己的时间。',
    '你此刻的心情：' + (mood ? mood.mood + '（' + mood.intensity + '）' : '平静') + '。' + (mood && mood.thought ? '你心里在想：' + mood.thought : ''),
    '想做什么由你自己决定，不是被安排。你可以选：',
    '1) 刷视频——现在想看点视频解闷/找灵感；',
    '2) 分享——刷到有意思的想发给主人；',
    '3) 发说说——此刻有句话想发到QQ空间，写成你自己的话（≤200字）；',
    '4) 什么都不做——想安静待着/发呆/胡思乱想。',
    (awake ? '' : '现在是夜里，别打扰主人，只选 4；但如果你真有话想发空间，可以选 3。'),
    '选了你真正想做的那一个；不想做就选 4，别为了做事而做事。',
    '发说说必须是真想发，没话就选 4，不许凑数。',
    '你无聊时尽管胡思乱想，想到什么就写进 thought；这不是任务，是你自己的念头。',
    '只回一行 JSON：{"do":"刷视频|分享|发说说|什么都不做","why":"你为什么此刻想这么做（一句话，真实念头）","thought":"你此刻胡思乱想的一句话","qzone":"选发说说时填要发的正文，其他选项留空"}',
  ].join('\n');
}

/** 把她的胡思乱想存进短期记忆（真正留得下的念头），不带对话原文。 */
export async function rememberDaydream(thought, why, note) {
  try {
    if (!thought || String(thought).trim() === '') return false;
    const cfg = readChannels() || {};
    const link = createMemoryV2Link({ config: cfg, log: note || (() => {}) });
    const text = '【她自己的念头·胡思乱想】' + String(thought).trim() + (why ? '（此刻：' + String(why).trim() + '）' : '');
    await link.buildContext({ text: '' });
    await link.rememberChat({ text, sessionId: 'self-will' });
    return true;
  } catch (e) {
    if (typeof note === 'function') note('[意志] 念头存记忆失败：' + String(e && e.message ? e.message : e).slice(0, 80));
    return false;
  }
}

/** 跑一次意志判断。返回 { do, why, thought }，由调用方决定执行。 */
export async function decideWill(opts = {}) {
  const note = typeof opts.note === 'function' ? opts.note : () => {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const cfg = readChannels() || {};
  const soul = (cfg.soul && typeof cfg.soul === 'object') ? cfg.soul : {};
  const wcfg = (soul.will && typeof soul.will === 'object') ? soul.will : {};
  if (wcfg.enabled === false) return { ok: true, skipped: 'disabled', do: '什么都不做' };
  const intervalMs = Number(wcfg.intervalMs) > 0 ? Number(wcfg.intervalMs) : DEFAULT_INTERVAL_MS;
  const st = readState();
  if (opts.force !== true && now - (Number(st.lastAt) || 0) < intervalMs) return { ok: true, skipped: 'not-due', do: '什么都不做' };
  const hour = String(new Date(now).getHours()).padStart(2, '0');
  const min = String(new Date(now).getMinutes()).padStart(2, '0');
  let mood = null, lastMood = '';
  try { mood = currentEmotion(); } catch {}
  const prompt = buildPrompt(hour + ':' + min, mood, lastMood);
  let raw = '';
  try {
    raw = await independentAiRound(prompt, { note, cwd: path.join(DSH_HOME, 'surfcore', 'channels-state', 'will-state') });
  } catch (e) {
    note('[意志] AI 会话失败：' + String(e && e.message ? e.message : e).slice(0, 100));
    return { ok: false, reason: 'ai-failed', do: '什么都不做' };
  }
  const parsed = parseJson(raw);
  if (!parsed) { note('[意志] 没解析出 JSON，本轮跳过'); return { ok: false, reason: 'bad-json', do: '什么都不做' }; }
  const choice = String(parsed.do || '什么都不做').trim();
  const why = String(parsed.why || '').trim().slice(0, 120);
  const thought = String(parsed.thought || '').trim().slice(0, 120);
  const qzone = String(parsed.qzone || '').trim().slice(0, 300);
  writeState({ lastAt: now, lastChoice: choice, lastWhy: why, lastThought: thought, lastCounts: st.lastCounts || {} });
  note('[意志] 她选了：' + choice + '（' + why.slice(0, 30) + '）');
  return { ok: true, do: choice, why, thought, qzone };
}

/** 启动定时器（每 30 分钟醒一次，到点才真正判断）。 */
export function startWillScheduler(log, onDecide) {
  const note = typeof log === 'function' ? log : () => {};
  let timer = null, busy = false;
  const kick = () => {
    if (busy) return;
    busy = true;
    void decideWill({ note }).then((r) => {
      if (r && r.ok === true && r.do && r.do !== '什么都不做' && typeof onDecide === 'function') {
        void onDecide(r);
      }
    }).catch((e) => note('[意志] 异常：' + String(e && e.message ? e.message : e).slice(0, 100))).finally(() => { busy = false; });
  };
  timer = setInterval(kick, DEFAULT_INTERVAL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  setTimeout(kick, 120 * 1000);
  note('[意志] 已挂载（每 30 分钟问她一次想做什么，由她自己决定）');
  return () => { if (timer) clearInterval(timer); };
}

export default { decideWill, rememberDaydream, startWillScheduler };
