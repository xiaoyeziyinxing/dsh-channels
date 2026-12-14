/**
 * growth-tools.js：六个成长机制的工具面（对应 dsh-fish 六维度）。
 * judge 写判断 / refuse 记拒绝 / revise 反悔 / touch 提起或检验 / growth 看阶段 / stance 看立场。
 * 全部走 growth.js 账本，只增不删。默认启用；关掉在 channels.json growth.enabled=false。
 */
import * as G from './growth.js'

const ok = (o) => ({ ok: true, content: [{ type: 'text', text: JSON.stringify(o) }] })
const bad = (e) => ({ ok: false, content: [{ type: 'text', text: String(e) }] })
function call(fn) { try { const r = fn(); return r && r.ok === false ? bad(r.error) : ok(r) } catch (e) { return bad(e && e.message ? e.message : e) } }

export function registerGrowthTools(ctx, o = {}) {
  const log = typeof o.log === 'function' ? o.log : () => {}
  const tools = ctx && ctx.tools
  if (!tools || typeof tools.register !== 'function') return { ok: false, registered: [], error: 'ctx.tools.register 不可用' }
  const specs = [
    {
      name: 'growth_judge',
      description: '写下一条属于自己的判断或拒绝。判断会进只增不删的成长账本，反复提起或被检验会固化。kind=judgment(判断)/refusal(真的拒绝过一件事)/reflect(回顾发现自己变了)。source 写清从哪来：亲见/转述/自述。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        text: { type: 'string', description: '判断正文，一句话说完' },
        kind: { type: 'string', enum: ['judgment', 'refusal', 'reflect'], description: 'judgment 判断 / refusal 真拒绝过 / reflect 回顾发现改变' },
        source: { type: 'string', enum: ['亲见', '转述', '自述'], description: '这条判断的依据从哪来' },
        evidence: { type: 'string', description: '凭据出处：引号原话/日期/视频/日志，可留空' }
      }, required: ['text'] },
      run: (a) => call(() => G.addJudgment({ text: a.text, kind: a.kind || 'judgment', source: a.source || '自述', evidence: a.evidence || '' })),
    },
    {
      name: 'growth_touch',
      description: '记一次「被提起」或「被检验」。同一判断提起满3次、或检验满2次会固化成长久立场。被现实打脸、被验证过就来记一笔。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', description: '判断编号 J开头' },
        type: { type: 'string', enum: ['mention', 'check'], description: 'mention 被再次提起 / check 被现实检验过' }
      }, required: ['id', 'type'] },
      run: (a) => call(() => G.touchJudgment(a.id, a.type)),
    },
    {
      name: 'growth_revise',
      description: '反悔手续：历史只增不删，不能后台改写。对一条旧判断做 confirm(确认还站得住)/revise(修正)/overrule(推翻)，推翻或修正要给新说法。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', description: '要反悔的判断编号' },
        decision: { type: 'string', enum: ['confirm', 'revise', 'overrule'], description: '确认/修正/推翻' },
        text: { type: 'string', description: '修正或推翻后的新判断，confirm 可留空' }
      }, required: ['id', 'decision'] },
      run: (a) => call(() => G.reviseJudgment(a.id, a.decision, { text: a.text || '' })),
    },
    {
      name: 'growth_status',
      description: '看自己的成长阶段和三道瓶颈进度：写判断/真拒绝2次/推翻自己2次/回顾发现改变。四阶段走完才长立场。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      run: () => call(() => G.growthStage()),
    },
    {
      name: 'her_stance',
      description: '只读：核对长出来的立场，每条由哪几次拒绝/判断/反悔长成。四阶段全走完才有。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      run: () => call(() => G.stanceView()),
    },
  ]
  const registered = []
  const TEXT = (t) => [{ type: 'text', text: String(t) }]
  for (const spec of specs) {
    // 2026-12-14 修：新版 DSH 要求 output { schema, render } + execute（旧 run 不认）。
    const mapped = {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_a, v) => {
          if (v && Array.isArray(v.content)) return v.content
          return TEXT(v && v.ok === true ? '好的' : '记下了')
        },
      },
      async execute(args) {
        const a = args || {}
        try { return spec.run(a) } catch (e) { return bad(e) }
      },
    }
    try { tools.register(mapped); registered.push(spec.name) }
    catch (e) { log('[growth] 注册 ' + spec.name + ' 失败：' + String(e && e.message ? e.message : e)) }
  }
  return { ok: registered.length === specs.length, registered }
}
