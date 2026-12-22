/**
 * literature-tools.js —— 文献工具（2026-12-22，主人授权紫轩自行查文献做自我迭代）
 *
 * 两个工具：
 *   literature_search  按主题检索文献（OpenAlex/arXiv/CrossRef），返回标题/年份/作者/摘要
 *   literature_read    读一篇文献的摘要（按 DOI/OpenAlex id/arXiv id）
 */
import { literatureSearch, literatureRead, rememberLit } from './literature.js';

const TEXT = (t) => [{ type: 'text', text: String(t) }];

export function registerLiteratureTools(ctx, o) {
  const log = typeof (o && o.log) === 'function' ? o.log : () => {};
  const tools = ctx && ctx.tools;
  if (!tools || typeof tools.register !== 'function') return { ok: false, registered: [], error: 'ctx.tools.register 不可用' };

  const outSchema = {
    schema: { type: 'object', additionalProperties: true },
    render: (_a, v) => {
      if (v && Array.isArray(v.content)) return v.content;
      let body = '';
      try { body = JSON.stringify(v, null, 1); } catch (e) { body = String(v); }
      return TEXT(String(body === undefined ? '' : body).slice(0, 4000));
    },
  };

  const specs = [
    {
      name: 'literature_search',
      description: '按主题检索学术文献（OpenAlex/arXiv/CrossRef）。想学会某个概念、找自我迭代的参考依据时用。返回标题、年份、作者、摘要片段。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词（英文效果最好；中文也能试）' },
          limit: { type: 'number', description: '返回条数，默认 5（1~10）' },
          source: { type: 'string', description: 'openalex（默认）/ arxiv / crossref' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      async execute(args) {
        const a = args || {};
        const r = await literatureSearch(String(a.query === undefined ? '' : a.query), { limit: a.limit, source: a.source });
        log('[文献] 检索「' + String(a.query || '').slice(0, 30) + '」→ ' + (r.ok ? (r.items || []).length + ' 条' : ('失败 ' + r.error)));
        return r;
      },
    },
    {
      name: 'literature_read',
      description: '读一篇文献的摘要（给 DOI / OpenAlex id / arXiv id）。拿到检索结果的 url 后用它深入看内容。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'DOI 或 arXiv id 或 OpenAlex id（检索结果里的 url 字段）' },
          learn: { type: 'boolean', description: '读到后是否记进学习账本（默认 false）' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args) {
        const a = args || {};
        const r = await literatureRead(String(a.id === undefined ? '' : a.id));
        if (r && r.ok === true && a.learn === true) {
          try { rememberLit({ title: r.title, url: r.url || a.id, year: r.year, abstract: r.abstract }); } catch {}
        }
        return r;
      },
    },
  ];

  const registered = [];
  const errors = [];
  for (const spec of specs) {
    try {
      tools.register({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        output: outSchema,
        isConcurrencySafe: true,
        async execute(args) {
          try { return await spec.execute(args); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
        },
      });
      registered.push(spec.name);
    } catch (e) { errors.push(spec.name + ': ' + String(e && e.message ? e.message : e).slice(0, 120)); }
  }
  return { ok: errors.length === 0, registered, errors };
}

export default { registerLiteratureTools };
