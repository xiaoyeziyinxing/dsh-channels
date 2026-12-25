/**
 * memory.js —— 记忆层（dsh-mind）
 * 兼容只读旧 ~/.dsh/memory-v2 六层；新记忆走 mind-v2/memories.jsonl。
 * 检索按「当前状态相关性」评分，不靠堆整段旧记忆。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DSH, STATE_DIR, appendEvent, readJson } from './state.js';
import { dims } from './affect.js';

export const MEM_FILE = path.join(STATE_DIR, 'memories.jsonl');
const LEGACY = path.join(DSH, 'memory-v2');
const TIERS = ['shallow', 'surface', 'deep', 'short', 'long'];

function readLines(p) {
  try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter(Boolean); }
  catch { return []; }
}
function score(q, text, mood) {
  const s = String(text || '');
  const low = String(q || '').toLowerCase();
  let hits = 0;
  for (const k of low.split(/[\s，。！？、,.!?]+/).filter((x) => x.length >= 2)) {
    if (s.toLowerCase().includes(k)) hits += 1;
  }
  const [v, a] = dims(mood);
  const mv = Number(s.match(/valence[=:]\s*([-0-9.]+)/)?.[1]);
  const ma = Number(s.match(/arousal[=:]\s*([0-9.]+)/)?.[1]);
  const moodBonus = Number.isFinite(mv) && Number.isFinite(ma)
    ? (1 - Math.min(1, Math.abs(v - mv) * 0.6 + Math.abs(a - ma) * 0.4)) * 0.25
    : 0;
  return hits * 0.4 + moodBonus;
}

export function remember({ kind = 'episode', text, mood = '', tags = [], source = 'mind' }) {
  const body = String(text || '').trim();
  if (!body) return null;
  const rec = { id: 'm-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4).toString(36), at: Date.now(), kind, text: body.slice(0, 600), mood, tags, source };
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(MEM_FILE, JSON.stringify(rec) + '\n', 'utf8');
    appendEvent('memory-write', { id: rec.id, kind, mood });
  } catch {}
  return rec;
}

export function recall({ query = '', mood = '', limit = 5 } = {}) {
  const own = readLines(MEM_FILE);
  const legacy = [];
  for (const dom of ['emotional', 'work']) {
    for (const tier of TIERS) legacy.push(...readLines(path.join(LEGACY, dom, tier + '.jsonl')));
  }
  const all = own.concat(legacy.map((r) => ({ ...r, kind: 'legacy' })));
  const scored = all.map((r) => ({ r, s: score(query, r.text, mood) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (b.r.createdAt || b.r.at || 0) - (a.r.createdAt || a.r.at || 0));
  return scored.slice(0, Math.max(1, Math.min(20, limit))).map((x) => ({
    id: x.r.id, text: String(x.r.text || '').slice(0, 240), kind: x.r.kind || 'legacy',
    mood: x.r.mood || '', score: Math.round(x.s * 100) / 100,
    at: x.r.createdAt || x.r.at || 0,
  }));
}

export function memoryStats() {
  const own = readLines(MEM_FILE);
  const byKind = {};
  for (const r of own) byKind[r.kind] = (byKind[r.kind] || 0) + 1;
  const legacyCounts = {};
  for (const dom of ['emotional', 'work']) {
    legacyCounts[dom] = {};
    for (const tier of TIERS) legacyCounts[dom][tier] = readLines(path.join(LEGACY, dom, tier + '.jsonl')).length;
  }
  return { own: own.length, byKind, legacyCounts };
}
