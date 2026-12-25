/**
 * will.js —— 意志层（dsh-mind）
 * 内在驱动→念头→心愿/if-then→决策→结果。只写状态与事件，不派发、不推 QQ。
 */
import { STATE_DIR, appendEvent, loadState, saveState } from './state.js';
import fs from 'node:fs';
import path from 'node:path';

const DEDUPE_FILE = path.join(STATE_DIR, 'will-dedupe.jsonl');
const DRIVES = [
  { key: 'closeness', name: '想靠近', rate: 0.10, base: 0.3 },
  { key: 'expression', name: '想说话', rate: 0.08, base: 0.25 },
  { key: 'curiosity', name: '想知道', rate: 0.09, base: 0.28 },
  { key: 'rest', name: '想歇着', rate: 0.07, base: 0.25 },
  { key: 'mastery', name: '想长进', rate: 0.06, base: 0.20 },
];

function seenKeys() {
  try { return new Set(fs.readFileSync(DEDUPE_FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l).key)); }
  catch { return new Set(); }
}
function markSeen(key) {
  try { fs.appendFileSync(DEDUPE_FILE, JSON.stringify({ at: Date.now(), key }) + '\n', 'utf8'); } catch {}
}

export function advanceDrives(state) {
  const s = state || loadState();
  const now = Date.now();
  const last = Number(s.will.drivesAt) || now;
  const hours = Math.max(0, Math.min(48, (now - last) / 3600000));
  const out = {};
  for (const d of DRIVES) {
    const prev = Number(s.will.drives && s.will.drives[d.key]);
    let v = (Number.isFinite(prev) ? prev : d.base) + d.rate * hours;
    if (s.self.mood === '想念' || s.self.mood === '惦记') v += d.key === 'closeness' ? 0.08 : 0;
    if (s.self.mood === '疲惫' || s.self.mood === '困倦') v += d.key === 'rest' ? 0.12 : 0;
    out[d.key] = Math.round(Math.min(1, v) * 100) / 100;
  }
  s.will.drives = out;
  s.will.drivesAt = now;
  return out;
}

export function addWish(text, opts = {}) {
  const body = String(text || '').trim();
  if (!body) return { ok: false, reason: 'empty' };
  const key = 'wish:' + body.slice(0, 80);
  const seen = seenKeys();
  if (seen.has(key)) return { ok: false, reason: 'duplicate', key };
  const s = loadState();
  const wish = { id: 'w-' + Date.now().toString(36), text: body.slice(0, 120), at: Date.now(), status: opts.status || 'open', source: opts.source || 'self' };
  s.will.wishes = (s.will.wishes || []).concat([wish]).slice(-50);
  saveState(s);
  markSeen(key);
  appendEvent('wish-add', { id: wish.id, text: wish.text });
  return { ok: true, wish };
}

export function addPlan(when, then) {
  const w = String(when || '').trim(), t = String(then || '').trim();
  if (!w || !t) return { ok: false, reason: 'empty' };
  const key = 'plan:' + (w + '→' + t).slice(0, 100);
  const seen = seenKeys();
  if (seen.has(key)) return { ok: false, reason: 'duplicate', key };
  const s = loadState();
  const plan = { id: 'p-' + Date.now().toString(36), when: w.slice(0, 80), then: t.slice(0, 100), at: Date.now(), status: 'open' };
  s.will.plans = (s.will.plans || []).concat([plan]).slice(-30);
  saveState(s);
  markSeen(key);
  appendEvent('plan-add', { id: plan.id, when: plan.when, then: plan.then });
  return { ok: true, plan };
}

export function recordDecision(choice, why) {
  const s = loadState();
  const d = { at: Date.now(), choice: String(choice || '').slice(0, 60), why: String(why || '').slice(0, 160), mood: s.self.mood };
  s.will.lastDecision = d;
  s.will.decisions = (s.will.decisions || []).concat([d]).slice(-60);
  saveState(s);
  appendEvent('decision', d);
  return d;
}

export function willSnapshot() {
  const s = loadState();
  advanceDrives(s);
  return { drives: s.will.drives, wishes: s.will.wishes || [], plans: s.will.plans || [], lastDecision: s.will.lastDecision || null };
}
