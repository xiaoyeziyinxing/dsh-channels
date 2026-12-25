/**
 * learning.js —— 文献与自我迭代评估（dsh-mind）
 * 读文献产出只进记忆/评审，不派活、不推 QQ。
 */
import { appendEvent } from './state.js';
import { remember } from './memory.js';

export async function searchLiterature(query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: 'query required', items: [] };
  const limit = Math.max(1, Math.min(8, Number(opts.limit) || 4));
  try {
    const url = 'https://api.openalex.org/works?search=' + encodeURIComponent(q) + '&per-page=' + limit + '&select=id,doi,title,publication_year,abstract_inverted_index';
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'dsh-mind/0.1 (local)' } });
    if (!r.ok) return { ok: false, error: 'HTTP ' + r.status, items: [] };
    const j = await r.json();
    const items = (j.results || []).map((w) => {
      let abstract = '';
      try {
        const inv = w.abstract_inverted_index || {};
        const arr = [];
        for (const k of Object.keys(inv)) for (const i of inv[k]) arr[i] = k;
        abstract = arr.filter(Boolean).join(' ').slice(0, 500);
      } catch {}
      return { title: w.title || '', year: w.publication_year || 0, url: w.doi || w.id || '', abstract };
    }).filter((x) => x.title);
    return { ok: true, source: 'openalex', items };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 120), items: [] }; }
}

export function evaluateLearning(item, verdict) {
  const rec = remember({
    kind: 'learning',
    text: '文献《' + String(item.title || '').slice(0, 100) + '》：' + String(verdict || '').slice(0, 300),
    mood: '', tags: ['literature'], source: 'mind-learning',
  });
  appendEvent('learning-eval', { title: item.title || '', verdict: String(verdict || '').slice(0, 200), memoryId: rec && rec.id });
  return { ok: true, memoryId: rec && rec.id, silent: true };
}
