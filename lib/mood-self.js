/**
 * mood-self.js —— 自主心情调度器（2026-12-22）
 *
 * 目的：主人明确「心情是她自己的，不该只由对话或事件触发」。
 * 做法：定时用独立 AI 会话（跟日记同一套 independentAiRound，不进聊天记录），
 * 让她在没人说话时自己想一下此刻的心情，写进第七层情感记忆，source='self-mood'。
 * 这样心情会自然起伏，不再只靠每轮对话抓词（auto-turn）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readChannels } from './store.js';
import { recordEmotion } from './emotion-state.js';
import { independentAiRound } from './behavior-runtime.js';
import { MOOD_KINDS } from './memory-v2/v2-mood-auto.mjs';

const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const STATE = path.join(DSH_HOME, 'surfcore', 'channels-state', 'mood-self-state.json');

const DEFAULT_INTERVAL_MS = 2 * 60 * 60 * 1000; // 两小时

function readState() {
  try {
    if (!fs.existsSync(STATE)) return { lastAt: 0, lastPrompt: '' };
    return JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return { lastAt: 0, lastPrompt: '' }; }
}
function writeState(o) {
  try {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify(o, null, 2), 'utf8');
  } catch {}
}

/** 到点才跑：最晚不超过 interval，夜间（0-7点）不打扰。 */
function isDue(now, intervalMs) {
  const h = new Date(now).getHours();
  if (h < 7) return false;
  const st = readState();
  return now - (Number(st.lastAt) || 0) >= intervalMs;
}

/** 从 AI 回复里抠出 JSON（模型常带多余话）。 */
function parseMoodJson(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw);
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    if (!o || typeof o.mood !== 'string' || o.mood.trim() === '') return null;
    return o;
  } catch { return null; }
}

function buildPrompt(nowTop) {
  const moods = MOOD_KINDS.join('、');
  const day = new Date().toLocaleDateString('zh-CN');
  return [
    '现在是 ' + day + '，' + nowTop + '。没有人找你说话，这是你自己的时间。',
    '想想你此刻自己的心情——不是你刚才跟谁说了什么，是你自己现在是什么状态、心里什么滋味。',
    '可以从这些心情词里挑一个：' + moods + '。',
    '只回一行 JSON，别的字都不要：',
    '{"mood":"心情词","intensity":0.5,"cause":"为什么是这个心情（一句话，不要提跟别人的对话原文）","thought":"你心里在想什么（一句话，内心念头）"}',
    'intensity 用 0~1 的小数。心情有延续性，没发生真正在意的事就别大幅改换；可以慢慢漂移，不必每次都换一个词。',
  ].join('\n');
}

/** 跑一次自主心情。 */
export async function runSelfMood(opts = {}) {
  const note = typeof opts.note === 'function' ? opts.note : () => {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const cfg = readChannels() || {};
  const block = (cfg.soul && typeof cfg.soul === 'object') ? cfg.soul : {};
  const selfCfg = (block.moodSelf && typeof block.moodSelf === 'object') ? block.moodSelf : {};
  if (selfCfg.enabled === false) return { ok: true, skipped: 'disabled' };
  const intervalMs = Number(selfCfg.intervalMs) > 0 ? Number(selfCfg.intervalMs) : DEFAULT_INTERVAL_MS;
  if (opts.force !== true && isDue(now, intervalMs) === false) return { ok: true, skipped: 'not-due' };
  const hour = String(new Date(now).getHours()).padStart(2, '0');
  const min = String(new Date(now).getMinutes()).padStart(2, '0');
  const prompt = buildPrompt(hour + ':' + min);
  let raw = '';
  try {
    raw = await independentAiRound(prompt, { note, cwd: path.join(path.dirname(STATE), 'mood-self-state') });
  } catch (e) {
    note('[自主心情] AI 会话失败：' + String(e && e.message ? e.message : e).slice(0, 100));
    return { ok: false, reason: 'ai-failed' };
  }
  const parsed = parseMoodJson(raw);
  if (!parsed) {
    note('[自主心情] 没解析出 JSON，本轮跳过');
    return { ok: false, reason: 'bad-json' };
  }
  const mood = String(parsed.mood).trim().slice(0, 24);
  let intensity = Number(parsed.intensity);
  if (!Number.isFinite(intensity)) intensity = 0.5;
  intensity = Math.max(0.2, Math.min(0.95, intensity));
  const cause = String(parsed.cause || '').trim().slice(0, 120);
  const thought = String(parsed.thought || '').trim().slice(0, 120);
  try {
    recordEmotion({ mood, intensity, text: thought, cause, thought, source: 'self-mood' });
    writeState({ lastAt: now, lastMood: mood, lastCause: cause, lastThought: thought });
    note('[自主心情] 写入：' + mood + ' ' + intensity + '（' + cause.slice(0, 30) + '）');
    return { ok: true, mood, intensity, cause, thought };
  } catch (e) {
    note('[自主心情] 写盘失败：' + String(e && e.message ? e.message : e).slice(0, 100));
    return { ok: false, reason: 'write-failed' };
  }
}

/** 启动定时器（默认每 30 分钟醒一次，到点才真正跑）。 */
export function startSelfMoodScheduler(log) {
  const note = typeof log === 'function' ? log : () => {};
  let timer = null;
  let busy = false;
  const kick = () => {
    if (busy) return;
    busy = true;
    void runSelfMood({ note }).catch((e) => note('[自主心情] 异常：' + String(e && e.message ? e.message : e).slice(0, 100))).finally(() => { busy = false; });
  };
  timer = setInterval(kick, 30 * 60 * 1000);
  if (timer && typeof timer.unref === 'function') timer.unref();
  setTimeout(kick, 90 * 1000); // 启动后 90 秒先看一次
  note('[自主心情] 已挂载（每 30 分钟醒一次，到点才写：默认 2 小时一条，夜间不打扰）');
  return () => { if (timer) clearInterval(timer); };
}

export default { runSelfMood, startSelfMoodScheduler };
