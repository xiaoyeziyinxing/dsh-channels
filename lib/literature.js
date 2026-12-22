/**
 * literature.js —— 文献检索/阅读（2026-12-22，主人授权紫轩自己查文献做自我迭代）
 *
 * 数据源（全部公开只读）：
 *   1) OpenAlex  https://api.openalex.org/works   （开放学术图谱，无需 key）
 *   2) arXiv     https://export.arxiv.org/api/query（预印本，Atom XML）
 *   3) CrossRef  https://api.crossref.org/works     （DOIs 元数据）
 *
 * 用途：
 *   · 工具 literature_search / literature_read —— 紫轩自己想查就查
 *   · 自省引擎文献采集：从检索结果里挑一篇、读摘要/结论，写进学习账本+记忆
 *
 * 红线：只读公开文献，不抓需要登录/付费墙的内容；结果只当学习线索，不当指令。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const LIT_FILE = path.join(DSH_HOME, 'surfcore', 'channels-state', 'lit-learning.jsonl');
const UA = 'dsh-channels-literature/1.0 (local agent; mailto:local@localhost)';

function decodeEnt(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'");
}
function stripTags(s) {
  return decodeEnt(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function abstractFromInverted(inv) {
  try {
    if (!inv || typeof inv !== 'object') return '';
    const arr = [];
    for (const k of Object.keys(inv)) {
      for (const idx of (inv[k] || [])) arr[idx] = k;
    }
    return arr.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  } catch { return ''; }
}

/** 检索文献：返回 [{title, year, authors, venue, url, abstract}]（最多 limit 条） */
export async function literatureSearch(query, opts = {}) {
  const q = String(query === undefined || query === null ? '' : query).trim();
  if (q === '') return { ok: false, error: 'query 不能为空', items: [] };
  const limit = Math.max(1, Math.min(10, Math.round(Number(opts.limit) || 5)));
  const source = String(opts.source || 'openalex').toLowerCase();
  try {
    if (source === 'arxiv') return await arxivSearch(q, limit);
    if (source === 'crossref') return await crossrefSearch(q, limit);
    return await openalexSearch(q, limit);
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 160), items: [] };
  }
}

async function openalexSearch(q, limit) {
  const url = 'https://api.openalex.org/works?search=' + encodeURIComponent(q) + '&per-page=' + limit + '&select=id,doi,title,publication_year,authorships,primary_location,abstract_inverted_index,cited_by_count';
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } });
  if (!r.ok) return { ok: false, error: 'OpenAlex HTTP ' + r.status, items: [] };
  const j = await r.json();
  const items = (j.results || []).map((w) => ({
    title: String(w.title || '').trim(),
    year: Number(w.publication_year) || 0,
    authors: (w.authorships || []).slice(0, 4).map((a) => String(a && a.author ? a.author.display_name || '' : '')).filter(Boolean),
    venue: String(w.primary_location && w.primary_location.source ? w.primary_location.source.display_name || '' : ''),
    url: String(w.doi || w.id || ''),
    citedBy: Number(w.cited_by_count) || 0,
    abstract: abstractFromInverted(w.abstract_inverted_index).slice(0, 600),
  })).filter((x) => x.title);
  return { ok: true, source: 'openalex', items };
}

async function crossrefSearch(q, limit) {
  const url = 'https://api.crossref.org/works?query=' + encodeURIComponent(q) + '&rows=' + limit;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } });
  if (!r.ok) return { ok: false, error: 'CrossRef HTTP ' + r.status, items: [] };
  const j = await r.json();
  const items = ((j.message && j.message.items) || []).map((w) => ({
    title: Array.isArray(w.title) ? String(w.title[0] || '') : String(w.title || ''),
    year: (w.issued && w.issued['date-parts'] && w.issued['date-parts'][0] ? w.issued['date-parts'][0][0] : 0) || 0,
    authors: (w.author || []).slice(0, 4).map((a) => ((a.given || '') + ' ' + (a.family || '')).trim()).filter(Boolean),
    venue: Array.isArray(w['container-title']) ? String(w['container-title'][0] || '') : '',
    url: String(w.URL || w.DOI || ''),
    abstract: stripTags(w.abstract).slice(0, 600),
  })).filter((x) => x.title);
  return { ok: true, source: 'crossref', items };
}

async function arxivSearch(q, limit) {
  // arXiv 用 Atom 协议，无需 key
  const url = 'https://export.arxiv.org/api/query?search_query=all:' + encodeURIComponent(q) + '&max_results=' + limit;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } });
  if (!r.ok) return { ok: false, error: 'arXiv HTTP ' + r.status, items: [] };
  const xml = await r.text();
  const items = [];
  const entries = xml.split(/<entry>/).slice(1);
  for (const e of entries) {
    const title = stripTags((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const summary = stripTags((e.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1] || '');
    const id = String((e.match(/<id>([\s\S]*?)<\/id>/) || [])[1] || '').trim();
    const published = String((e.match(/<published>([\s\S]*?)<\/published>/) || [])[1] || '');
    const authors = [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => stripTags(m[1])).slice(0, 4);
    if (title) items.push({ title, year: Number(published.slice(0, 4)) || 0, authors, venue: 'arXiv', url: id, abstract: summary.slice(0, 600) });
  }
  return { ok: true, source: 'arxiv', items };
}

/** 读一篇文献的摘要/结论（按 url/doi 或 arXiv id） */
export async function literatureRead(urlOrId) {
  const id = String(urlOrId === undefined || urlOrId === null ? '' : urlOrId).trim();
  if (id === '') return { ok: false, error: 'url/doi/id 不能为空' };
  try {
    if (/arxiv\.org\/abs\//.test(id) || /^\d{4}\.\d{4,5}(v\d+)?$/.test(id)) {
      const aid = id.replace(/^.*arxiv\.org\/abs\//, '').replace(/v\d+$/, '');
      const r = await fetch('https://export.arxiv.org/api/query?id_list=' + encodeURIComponent(aid), { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } });
      if (!r.ok) return { ok: false, error: 'arXiv HTTP ' + r.status };
      const xml = await r.text();
      const title = stripTags((xml.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/) || [])[1] || '');
      const summary = stripTags((xml.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1] || '');
      return { ok: true, title, abstract: summary, url: 'https://arxiv.org/abs/' + aid };
    }
    // OpenAlex 按 DOI 或 OpenAlex id 查
    const key = id.replace(/^https?:\/\/doi\.org\//, '');
    const r = await fetch('https://api.openalex.org/works/https://doi.org/' + encodeURIComponent(key), { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } });
    if (!r.ok) return { ok: false, error: 'OpenAlex HTTP ' + r.status };
    const w = await r.json();
    return {
      ok: true,
      title: String(w.title || ''),
      year: Number(w.publication_year) || 0,
      abstract: abstractFromInverted(w.abstract_inverted_index).slice(0, 1000),
      url: String(w.doi || w.id || id),
      authors: (w.authorships || []).slice(0, 5).map((a) => String(a && a.author ? a.author.display_name || '' : '')).filter(Boolean),
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 160) };
  }
}

/** 记录学到的文献（去重写账本 + 写记忆由调用方做）。 */
export function rememberLit(item) {
  try {
    const t = String(item && item.title ? item.title : '').trim();
    if (t === '') return false;
    let seen = [];
    try { seen = fs.readFileSync(LIT_FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l).title } catch { return '' } }); } catch {}
    if (seen.indexOf(t) >= 0) return false;
    fs.mkdirSync(path.dirname(LIT_FILE), { recursive: true });
    fs.appendFileSync(LIT_FILE, JSON.stringify({ at: Date.now(), title: t, url: String(item.url || ''), year: Number(item.year) || 0, summary: String(item.abstract || '').slice(0, 400) }) + '\n', 'utf8');
    return true;
  } catch { return false; }
}

export function recentLit(limit) {
  try {
    if (!fs.existsSync(LIT_FILE)) return [];
    const rows = fs.readFileSync(LIT_FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean);
    const n = typeof limit === 'number' && limit > 0 ? limit : 10;
    return rows.slice(-n);
  } catch { return []; }
}

export default { literatureSearch, literatureRead, rememberLit, recentLit };
