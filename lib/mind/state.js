/**
 * state.js —— 唯一状态中心（dsh-mind）
 * 所有心智状态一份权威：self / owner / relation / body / clock。
 * 只读兼容旧 ~/.dsh/memory-v2，不写原插件任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
export const DSH = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
export const STATE_DIR = path.join(DSH, 'mind-v2');
export const STATE_FILE = path.join(STATE_DIR, 'state.json');
export const EVENTS_FILE = path.join(STATE_DIR, 'events.jsonl');

export function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return fallback; }
}
export function writeJson(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
    return true;
  } catch { return false; }
}
export function appendEvent(type, payload) {
  try {
    fs.mkdirSync(path.dirname(EVENTS_FILE), { recursive: true });
    fs.appendFileSync(EVENTS_FILE, JSON.stringify({ at: Date.now(), type, payload }) + '\n', 'utf8');
    return true;
  } catch { return false; }
}

/** 只读导入旧数据，给新状态一个起点（不改任何旧文件）。 */
export function seedFromLegacy() {
  const moodFile = path.join(DSH, 'memory-v2', 'mood.jsonl');
  const ownerFile = path.join(DSH, 'memory-v2', 'owner-mood.jsonl');
  const lines = (f) => {
    try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(Boolean); }
    catch { return []; }
  };
  const mine = lines(moodFile).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const theirs = lines(ownerFile).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return {
    self: mine[0] ? { mood: String(mine[0].mood || '平静'), intensity: Number(mine[0].intensity) || 0.5, at: Number(mine[0].createdAt) || 0, source: 'legacy' } : { mood: '平静', intensity: 0.4, at: 0, source: 'default' },
    owner: theirs[0] ? { mood: String(theirs[0].mood || '平静'), intensity: Number(theirs[0].intensity) || 0.4, at: Number(theirs[0].createdAt) || 0, source: 'legacy' } : { mood: '平静', intensity: 0.4, at: 0, source: 'default' },
    counts: { herMood: mine.length, ownerMood: theirs.length },
  };
}

export function loadState() {
  const s = readJson(STATE_FILE, null);
  if (s && s.self && s.owner) return s;
  const seed = seedFromLegacy();
  const fresh = {
    version: 1,
    createdAt: Date.now(),
    self: seed.self,
    owner: seed.owner,
    relation: { distance: '亲密', trust: 0.8, lastInteractionAt: 0 },
    body: { energy: 0.7, sleepiness: 0.3, socialAppetite: 0.5 },
    affect: { prevMood: seed.self.mood, inertia: 0.65, lastShiftAt: seed.self.at },
    will: { drives: {}, wishes: [], plans: [], lastDecision: null },
    expression: { lastStyle: 'neutral', lastSentAt: 0 },
    legacyCounts: seed.counts,
  };
  writeJson(STATE_FILE, fresh);
  return fresh;
}

export function saveState(state) {
  state.updatedAt = Date.now();
  writeJson(STATE_FILE, state);
}

export function stateSnapshot(state) {
  const s = state || loadState();
  const h = new Date().getHours();
  const clock = h < 7 ? '深夜' : h < 11 ? '清早' : h < 14 ? '中午' : h < 18 ? '下午' : h < 23 ? '夜里' : '深夜';
  return {
    clock,
    self: s.self,
    owner: s.owner,
    relation: s.relation,
    body: s.body,
    affect: s.affect,
    willSummary: { wishes: (s.will && s.will.wishes || []).length, plans: (s.will && s.will.plans || []).length, lastDecision: s.will && s.will.lastDecision || null },
  };
}
