/**
 * dsh-memory-v2 · AI 记忆筛选（2026-12-02 主人需求）
 *
 * 需求原话：工作和感情不要定死会话，聊天里也会交代工作，要有一个 AI 筛选记忆的过程。
 * 解决：域分类不再只看 cwd，改为「AI 判定 + 关键词兜底」两级。
 *
 * 判定模型可配：
 *   mode: 'session'   → 跟随当前会话模型（零成本，缺省）
 *         'api'       → 用配置的 API 列表（自定义 OpenAI 兼容端点）
 *   apis: [{ name, base, key, model }]   自定义 API 列表，页面上增删
 *
 * 失败安全：AI 判定失败/超时 → 回落关键词判定，绝不影响记忆写入主链路。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CFG_DIR = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'memory-tiers')
const CFG_PATH = () => join(CFG_DIR(), 'config.json')

/** 读配置（剥 BOM） */
function readCfg() {
  try {
    return JSON.parse(readFileSync(CFG_PATH(), 'utf8').replace(/^\uFEFF/, ''))
  } catch { return {} }
}

/** 默认 scope 配置 */
export function defaultAiScope() {
  return {
    enabled: false,
    mode: 'session',           // session | api
    apis: [],                  // [{ name, base, key, model }]
    selectedApi: '',           // 选中哪个 API（按 name）
    fallbackKeyword: true,     // AI 失败时回落关键词
    confidence: 0.6,           // 置信度阈值（低置信回落关键词）
  }
}

export function getAiScope() {
  const cfg = readCfg()
  const s = cfg.aiScope && typeof cfg.aiScope === 'object' ? cfg.aiScope : {}
  const d = defaultAiScope()
  return { ...d, ...s, apis: Array.isArray(s.apis) ? s.apis : [] }
}

/** 写回 aiScope 段（保留其它键、保留 BOM 与否按原样） */
export function saveAiScope(patch) {
  const raw = readFileSync(CFG_PATH(), 'utf8')
  const hasBom = raw.charCodeAt(0) === 0xFEFF
  const cfg = JSON.parse(raw.replace(/^\uFEFF/, ''))
  const cur = getAiScope()
  const next = { ...cur, ...patch }
  // apis 整体替换（页面一次性提交全列表）
  if (Array.isArray(patch.apis)) next.apis = patch.apis.filter(a => a && a.name && a.base)
  cfg.aiScope = next
  writeFileSync(CFG_PATH(), (hasBom ? '\uFEFF' : '') + JSON.stringify(cfg, null, 2), 'utf8')
  return next
}

/** 选出本次判定要用的 API 配置 */
function pickApi(scope) {
  if (scope.mode !== 'api') return null
  const list = scope.apis || []
  const sel = list.find(a => a.name === scope.selectedApi) || list[0]
  return sel && sel.base && sel.model ? sel : null
}

/**
 * AI 判定一条文本的工作/感情归属。
 * 返回 { domain: 'work'|'emotional', confidence, via: 'ai'|'keyword-fallback'|'keyword-only', raw? }
 */
export async function classifyByAi(text, scope, { sessionCaller } = {}) {
  const prompt = [
    '判断下面这段话更适合记入哪个记忆库：',
    '- work：工作任务、代码、部署、项目、日程安排、技术问题、他交代给我做的事',
    '- emotional：情绪、聊天、日常、感情、生活、闲聊',
    '只回答一个 JSON：{"domain":"work或emotional","confidence":0到1的小数}',
    '不要输出别的任何内容。',
    '',
    '【待判断】',
    String(text || '').slice(0, 1500),
  ].join('\n')

  const api = pickApi(scope)
  // 通道一：自定义 API（OpenAI 兼容 chat/completions）
  if (scope.mode === 'api' && api) {
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 20000)
      const res = await fetch(api.base.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(api.key ? { authorization: 'Bearer ' + api.key } : {}),
        },
        body: JSON.stringify({
          model: api.model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          max_tokens: 60,
        }),
        signal: ctrl.signal,
      })
      clearTimeout(timer)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      const txt = String(data?.choices?.[0]?.message?.content || '')
      const m = txt.match(/\{[^}]*\}/)
      if (m) {
        const j = JSON.parse(m[0])
        const domain = j.domain === 'work' ? 'work' : 'emotional'
        const conf = Math.max(0, Math.min(1, Number(j.confidence) || 0.5))
        if (conf < (scope.confidence ?? 0.6)) return { domain, confidence: conf, via: 'keyword-fallback' }
        return { domain, confidence: conf, via: 'ai', raw: txt.slice(0, 120) }
      }
      throw new Error('无法解析模型输出')
    } catch (e) {
      return { via: 'keyword-fallback', error: String(e?.message || e).slice(0, 120) }
    }
  }
  // 通道二：跟随会话模型（由调用方注入 llm 句柄）
  if (scope.mode === 'session' && sessionCaller && typeof sessionCaller === 'function') {
    try {
      const txt = await sessionCaller(prompt)
      const m = String(txt || '').match(/\{[^}]*\}/)
      if (m) {
        const j = JSON.parse(m[0])
        const domain = j.domain === 'work' ? 'work' : 'emotional'
        const conf = Math.max(0, Math.min(1, Number(j.confidence) || 0.5))
        if (conf < (scope.confidence ?? 0.6)) return { domain, confidence: conf, via: 'keyword-fallback' }
        return { domain, confidence: conf, via: 'ai', raw: String(txt).slice(0, 120) }
      }
    } catch { /* 回落 */ }
  }
  return { via: 'keyword-fallback' }
}

/**
 * 域判据（2026-12-03 重做，三层：内容 → 路径 → 默认 emotional）。
 *
 * 为什么必须改（旧实现的三个硬伤，均已实测确认）：
 *   ① 老词表只覆盖「部署/脚本/接口」一类词，DSH 里最常见的
 *      「插件 / 通道 / 设置页 / 界面 / 页签 / 卡片 / 端点 / 工作区」全判不出来；
 *   ② 老实现把 cwd 判据挂在词表命中之后，词表一命中就 return，路径几乎轮不到；
 *   ③ 最要命的是：老 classifyByKeyword 被 v2-index 的 `if (scope.enabled)` 包着，
 *      而 config.json 里根本没有 aiScope 段 → getAiScope() 返回 enabled:false
 *      → 整个分支从不进入（v2.log 里一条 AISCOPE 都没有）→ 它是**死代码**；
 *      真正生效的只剩 v2-index 里 classifyDomain(cwd) 那条硬编码白名单，
 *      而本机真正的工作会话跑在 …\deepseek-harness\default-workspace\… 下，
 *      白名单一个都不匹配 → 工作对话全被判成 emotional。
 *
 * 优先级说明：本机实测 QQ 桥接会话与 surfcore 桌面会话的 cwd **完全相同**
 * （…\deepseek-harness\default-workspace\surfcore），路径无法区分二者，
 * 只有内容能把「Channels 通道设置是这个插件」判成 work、把「今天好累」判成 emotional。
 */
const WORK_CN_RE = /插件|通道|设置页|设置界面|设置里|界面|面板|页签|卡片|端点|接口|代码|脚本|配置文件|配置项|配置|参数|日志|报错|异常|堆栈|部署|发布|上线|安装|卸载|版本|仓库|工作区|函数|重构|编译|构建|迁移|派发|桥接|钩子|端口|依赖|前端|后端|数据库|缓存|队列|调试|修复|样式|源码|服务端|客户端|请求|响应|后台|目录|路径|文件|没有显示|没显示|显示不出|乱码|正则|编码|镜像|容器|键名|变量名/
const WORK_EN_RE = /\b(bug|api|git|npm|pnpm|node|css|html|json|yaml|toml|mjs|tsx|js|hook|workspace|debug|docker|localhost|endpoint|payload|script|config|plugin)\b/i

/** 路径判据：cwd 指向工作目录 → work。 */
const WORK_PATH_RE = /紫轩工作区|工作区|项目|project|仓库|repo|代码|code/i
const CODE_SEG_RE = /[\\/](src|lib|scripts|packages|plugins|agents|state|app|apps|server|client|backend|frontend)[\\/]/i

/** 路径判据单独入口。 */
export function classifyByPath(cwd) {
  const s = String(cwd || '')
  if (!s) return { domain: 'emotional', confidence: 0, via: 'no-path' }
  if (WORK_PATH_RE.test(s)) return { domain: 'work', confidence: 0.6, via: 'path-name' }
  // DSH 内部状态目录（\.dsh\…）下的会话是桥接/自动化 agent，不是主人的工作会话
  const underDsh = /[\\/]\.dsh([\\/]|$)/i.test(s)
  if (!underDsh && CODE_SEG_RE.test(s)) return { domain: 'work', confidence: 0.55, via: 'path-code' }
  return { domain: 'emotional', confidence: 0, via: 'path-neutral' }
}

/** 内容判据：命中技术词 → work。 */
export function classifyByContent(text) {
  const t = String(text || '')
  if (!t) return { domain: 'emotional', confidence: 0, via: 'content-empty' }
  if (WORK_CN_RE.test(t) || WORK_EN_RE.test(t)) return { domain: 'work', confidence: 0.7, via: 'content-word' }
  return { domain: 'emotional', confidence: 0.4, via: 'content-plain' }
}

/** 确定性域判定（常驻生效，不依赖 AI 开关）：内容信号 > 路径信号 > emotional。 */
export function classifyDeterministic(text, cwd) {
  const c = classifyByContent(text)
  if (c.domain === 'work') return c
  const p = classifyByPath(cwd)
  if (p.domain === 'work') return p
  return { domain: 'emotional', confidence: 0.5, via: 'default' }
}

/** 关键词兜底判定（保留旧签名/语义，供旧调用方使用）。 */
export function classifyByKeyword(text, cwd) {
  const c = classifyByContent(text)
  if (c.domain === 'work') return { domain: 'work', confidence: 0.7, via: 'keyword-only' }
  const p = classifyByPath(cwd)
  if (p.domain === 'work') return { domain: 'work', confidence: p.confidence, via: 'keyword-only' }
  return { domain: 'emotional', confidence: 0.5, via: 'keyword-only' }
}

/** 挂载设置页路由：GET/POST /dsh-memory/v2/aiscope */
export function mountAiScopeRoutes({ ctx, log = () => {} }) {
  const webServer = ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') return null
  const json = (res, code, obj) => {
    res.statusCode = code
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(obj))
  }
  const isTrusted = (req) => {
    try {
      const h = req.headers || {}
      const local = ['127.0.0.1', '::1', 'localhost'].includes(String(h.host || '').split(':')[0])
      return local || h['x-dsh-trusted'] === '1'
    } catch { return false }
  }
  const off = webServer.register({
    kind: 'exact',
    path: '/dsh-memory/v2/aiscope',
    handler: async (req, res) => {
      if (!isTrusted(req)) { json(res, 403, { ok: false, error: '不受信任的访问来源' }); return }
      if (req.method === 'GET') {
        const scope = getAiScope()
        // 脱敏：key 只回是否已填
        scope.apis = (scope.apis || []).map(a => ({ name: a.name, base: a.base, model: a.model, hasKey: !!a.key }))
        json(res, 200, { ok: true, scope })
        return
      }
      if (req.method === 'POST') {
        let body = ''
        await new Promise((resolve) => { req.on('data', c => { body += c; if (body.length > 1e6) req.destroy() }); req.on('end', resolve) })
        let p
        try { p = JSON.parse(body || '{}') } catch { json(res, 400, { ok: false, error: 'JSON 解析失败' }); return }
        // key 语义：带 hasKey 的旧条目（未改 key）→ 保留原 key；新条目/带 key 字段 → 用新值
        const cur = getAiScope()
        const curByName = new Map((cur.apis || []).map(a => [a.name, a]))
        if (Array.isArray(p.apis)) {
          p.apis = p.apis.map(a => {
            const old = curByName.get(a.name)
            const key = (a.key !== undefined && a.key !== '') ? a.key : (old ? old.key : '')
            return { name: String(a.name || '').slice(0, 60), base: String(a.base || '').trim(), model: String(a.model || '').trim(), key }
          }).filter(a => a.name && a.base && a.model)
        }
        const next = saveAiScope(p)
        log('AISCOPE_SAVE', JSON.stringify({ mode: next.mode, apis: (next.apis || []).length }))
        json(res, 200, { ok: true, scope: { ...next, apis: next.apis.map(a => ({ name: a.name, base: a.base, model: a.model, hasKey: !!a.key })) } })
        return
      }
      json(res, 405, { ok: false, error: 'method not allowed' })
    },
  })
  return off
}
