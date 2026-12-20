// v2-index.mjs - dsh-memory-v2 的 cordis 入口
// 只挂新心智层的工具；老引擎 index.mjs/memory.mjs 保持不动当底座。
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, mkdirSync } from 'node:fs'
import { createV2Memory } from './v2.mjs'
import { buildV2Payload, renderV2Html } from './v2-star.mjs'
import { mountStar } from './v2-star-route.mjs'
import { registerV2RecallSegment } from './v2-inject.mjs'
import { createMoodAutoWriter } from './v2-mood-auto.mjs'
import { recordEmotion } from '../emotion-state.js'
import { createEmotionSplitter } from './v2-emotion-split.mjs'
import { getAiScope, classifyByAi, classifyByKeyword, classifyDeterministic, classifyByPath, classifyByContent, mountAiScopeRoutes } from './v2-aiscope.mjs'

export const name = 'memory-v2'
export const inject = ['tools', 'systemPrompt']

/**
 * assistant 侧条目的 source 标识（2026-12-03 新增）。
 * 与既有 'session/event'（真人输入）、'emotion-split'（情绪颗粒）并列，不覆盖它们；
 * 这样日后可单独统计/审计/批量清理「我这边说过的话」，不影响历史两条 source 的语义。
 */
export const ASSISTANT_SOURCE = 'session/assistant'

/**
 * 入库污染闸（2026-12-07 修）：挡掉派发模板 / 系统提示 / JSON dump / 路径代码痕迹 / 纯进度汇报。
 * 只作用于新写入；历史数据走单独的清库脚本。返回 true = 该丢弃。
 * 设计原则：宁可漏记一条废话，不可把垃圾沉淀成长期记忆（一旦进浅层，promoteTiers 迟早把它抬进表层）。
 */

/** 英文思考碎片（模型独白被误发/误记的特征） */

/**
 * 工作区记忆白名单（2026-12-08）：work 域只记「问题-处理-结果-经验」四类实质内容。
 * 判据 = 语义信号词 + 长度下限。命中任意一类且非流水碎片即保留。
 * 情感域不走此闸（人格/惦记/日记/情绪照旧）。
 */
/**
 * 按句拆分 + 逐句判域（2026-12-08）。
 * 同一对话框里聊天和活混着：整段判一个域必然出错。
 * 这里把一段话拆成句子，逐句判 work/emotional，同域的句子合并后分别写入。
 * 只拆有明确分隔的（句号/问号/叹号/换行）；拆不出多句就原样返回单块。
 */
export function splitByDomain(text, baseDomain) {
  const t = String(text || '').trim();
  const parts = t.split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter((s) => s.length >= 4);
  if (parts.length === 0) return [{ domain: baseDomain, text: t }];
  const workRe = /插件|通道|配置|代码|脚本|接口|报错|部署|重启|端口|日志|派发|桥接|npm|api|token|config|debug|测试|函数|重构|迁移|页签|入口|按钮|模块|数据库|缓存|队列|修复|文件|路径|安装|编译|构建|请求|响应|服务端|客户端|命令行|终端|进程|内存|磁盘|网络|报错|异常|堆栈/i;
  const lifeRe = /累|困|睡|吃|饭|饿|上班|下班|值班|回家|出门|开心|难过|生气|委屈|想你|喜欢|讨厌|担心|惦记|陪|抱|晚安|早安|梦|生日|朋友|家|身体|病|疼|医院|休息|放假|周末|玩|心情|情绪|感觉/;
  // 情绪记录（小叶子感到X / 心情 / 夸我 / 难过）优先留 emotional，不被技术词拖走。
  const emoRecord = /^小叶子(感到|说|夸|问|笑|哭|生气|开心)|^她(感到|说|夸)|当时心情|情绪|心情[：:]/;
  if (emoRecord.test(t)) return [{ domain: 'emotional', text: t }];
  const blocks = [];
  let cur = { domain: baseDomain, texts: [] };
  for (const p of parts) {
    const isWork = workRe.test(p);
    const isLife = lifeRe.test(p);
    // 单句有明确信号就按信号走（不被整段 baseDomain 拖偏）；都没信号才用 baseDomain。
    let d = baseDomain;
    if (isWork && !isLife) d = 'work';
    else if (isLife && !isWork) d = 'emotional';
    else if (isWork && isLife) d = baseDomain;
    if (d !== cur.domain) {
      if (cur.texts.length) blocks.push({ domain: cur.domain, text: cur.texts.join('') });
      cur = { domain: d, texts: [] };
    }
    cur.texts.push(p);
  }
  if (cur.texts.length) blocks.push({ domain: cur.domain, text: cur.texts.join('') });
  return blocks.length ? blocks : [{ domain: baseDomain, text: t }];
}

/**
 * 会话角色识别（2026-12-08 superagent 模式）：
 * 主会话 = 聊天会话（channels.json 里的 qq 绑定 + bridgeSessions）；其余 sessionId 都是 worker。
 * worker 的过程旁白不进记忆，只留提炼后的结论。
 */
let _mainSids = null;
export function mainSessionIds() {
  if (_mainSids !== null) return _mainSids;
  const set = new Set();
  try {
    const dsh = process.env.DSH_HOME || join(homedir(), '.dsh');
    const cfg = JSON.parse(readFileSync(join(dsh, 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, ''));
    const q = cfg.bindings && cfg.bindings.qq && cfg.bindings.qq.sessionId;
    if (q) set.add(String(q));
    const bs = cfg.bridgeSessions || {};
    for (const k of Object.keys(bs)) if (bs[k]) set.add(String(bs[k]));
    // 全局绑定也可能有
    const g = cfg.bindings && cfg.bindings.global && cfg.bindings.global.sessionId;
    if (g) set.add(String(g));
  } catch (e) { /* 读不到就保守：不启用角色分流 */ }
  _mainSids = set;
  return set;
}

/** 是否 worker 会话（非主会话）。主会话列表为空时一律返回 false（保守）。 */
export function isWorkerSession(sid) {
  const mains = mainSessionIds();
  if (mains.size === 0) return false;
  return mains.has(String(sid || '')) === false;
}

export function worthRecordingForWork(text) {
  const t = String(text || '').trim()
  // 强结论信号无视长度门槛（worker 汇报常很短，如「修好了，六项全绿」）
  if (/^(修好|搞定|完成|全绿|已修复|已合入|已上线|已发布|已经好了|都弄好了)/.test(t) || /(全绿|全部通过|修好了|搞定了|已生效|已合入)/.test(t)) return true
  if (t.length < 30) return false            // 流水/应答天然短
  // ① 问题定位：发现故障、根因、卡点
  if (/根因|卡点|定位(到|了)|查明|排查|原因(是|在于)|发现.{2,12}(问题|bug|故障|缺陷)/.test(t)) return true
  // ② 处理动作：改了什么、怎么修的
  if (/(修|改|加|删|重写|重构|落地|合入|回滚|部署|上线|热同步|patch)了?/.test(t) && /(验证|冒烟|测试|语法|通过|生效)/.test(t)) return true
  // ③ 处理结果：结论/状态
  if (/^(结论|结果|收尾|搞定|完成|全绿|通过)[:：，]|全绿|零失败|已生效|已合入|已修复/.test(t)) return true
  // ④ 经验教训：规矩、避坑、以后注意
  if (/经验|教训|避坑|以后(要|别|注意)|规矩|记住：|下次(注意|记得)|坑[:：]/.test(t)) return true
  return false
}


/**
 * 情感对话提炼（2026-12-08）：长对话（>=80字）不整段入库，按句提炼。
 * 只保留含情感信号/事实/约定的句子，其余叙述性内容丢弃。
 * 短句（<80字）原样保留——情感原话本身有价值。
 */
export function distillEmotionalText(text) {
  const t = String(text || '').trim()
  if (t.length < 80) return t
  // 按句切分（中英文句号/问叹号/换行）
  const sentences = t.split(/(?<=[。！？!?\n])/).map(s => s.trim()).filter(s => s.length >= 4)
  const EMOTION_SIGNAL = /喜欢|讨厌|爱|想他|想你|心疼|难过|开心|生气|委屈|吃醋|撒娇|傲娇|累|晚安|早安|想我|陪你|哄|在意|惦记|答应|约定|说好|生日|纪念日|值班|上班|下课|吃饭|睡觉|熬夜|生病|感冒|累死|忙|梦到/
  const FACT_SIGNAL = /是\d|有\d|发了|买了|拿了|考了|去了|回来|到家|下班|见(到|了)|说(要|好|过)|决定|打算|准备/
  const kept = sentences.filter(s => EMOTION_SIGNAL.test(s) || FACT_SIGNAL.test(s))
  // 一句信号都没有 → 整段视为流水，丢弃（返回空 = 不入库）
  if (!kept.length) return ''
  const out = kept.join('')
  // 提炼后过短（少于15字）信息量不足，丢弃
  return out.length >= 15 ? out : ''
}

export function looksLikeThoughtLeak(text) {
  const t = String(text || '').trim()
  if (!t) return false
  const en = (t.match(/[A-Za-z]/g) || []).length
  const zh = (t.match(/[\u4e00-\u9fa5]/g) || []).length
  if (en < 8 || zh > en * 0.5) return false
  return /^(let me|i need to|i'll|user gave|this is clearly|now let|continuing|wait,|hmm,? (let|so)|first,? (let|i))/i.test(t)
    || /\b(tool[-_ ]?call|function_call|tool_use)\b/i.test(t)
}

export function looksLikeMemoryNoise(text) {
  const t = String(text || '').trim()
  if (!t) return true
  // 派发任务模板（QQ/B站/抖音通道转进来的整段指令）
  if (/【派发任务|来源通道：|请在当前工作区|不要反问、不要等确认/.test(t)) return true
  // 系统提示 / 人设卡 / 规则块整段
  if (/（系统提示：|^【规则】|你现在是|系统提示：|^## 硬规则|^# .*规范/.test(t)) return true
  if (t.length >= 400 && /\*\*|禁止|必须|不要/.test(t) && /规则|要求|规范|人设/.test(t)) return true
  // 工具返回值 / JSON 结构 dump（以 { 或 [ 开头且带引号键）
  if (/^[{[]/.test(t) && /"[A-Za-z_][A-Za-z0-9_]*"\s*:/.test(t)) return true
  // 代码路径 / 会话 id / 命令痕迹（高置信：出现反斜杠盘符或 .mjs/.js 文件名）
  if (/[A-Za-z]:\\|\\Users\\|node_modules|\.mjs\b|\.js\b|Get-Content|Set-Content|session-[0-9a-f]{8}/.test(t)) return true
  // 纯进度汇报：以典型"我在干活"开头，且句子短、无实质信息量
  if (/^(找到|看看|我来|继续|现在我来|先|直接|定位|查一下|验证|改用|恢复|找到线索|追踪)/.test(t) && t.length <= 120) return true
  return false
}

/** 实时读 memory-tiers 配置（开关每轮现读，改完下一轮即生效，不用重启）。 */
function readMemCfg() {
  try {
    return JSON.parse(readFileSync(join(dshHome(), 'memory-tiers', 'config.json'), 'utf8').replace(/^\uFEFF/, ''))
  } catch { return {} }
}

function dshHome() { return process.env.DSH_HOME || join(homedir(), '.dsh') }
function dataDir() {
  // 2026-12-07 修：数据实际一直在 ~/.dsh/memory-v2。
  // 历史上靠 config.json 的 BOM 让 JSON.parse 抛错才"回退"到这里；
  // 那个 __v2 分支是从未落地的旧设计——一旦 config 变干净就会切到空目录，
  // 重启即失忆。这里固定单一真相源，不再依赖 BOM 这种巧合。
  return join(dshHome(), 'memory-v2')
}

export function apply(ctx) {
  const dir = dataDir()
  const logDir = join(dshHome(), 'memory-v2')
  try { mkdirSync(dir, { recursive: true }) } catch {}
  try { mkdirSync(logDir, { recursive: true }) } catch {}
  const mem = createV2Memory({ dir, logFile: join(logDir, 'v2.log') })
  ctx.logger?.info?.('[memory-v2] 心智记忆就绪：' + dir)

  // ── 全平台对话注入：每轮走加权多候选检索，带心情注入 systemPrompt ──
  try {
    const sp = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : ctx.systemPrompt
    if (sp && typeof sp.context === 'function') { registerV2RecallSegment(ctx, sp, mem); ctx.logger?.info?.('[memory-v2] 记忆注入段已挂载') }
    else ctx.logger?.warn?.('[memory-v2] systemPrompt 不可用，注入段未挂载')
  } catch (e) { ctx.logger?.warn?.('[memory-v2] 记忆注入挂载失败: ' + e.message) }

  // ── 对话对接（致命缺陷修复）：session/event → v2 记忆 ──
  // 原来 v2 只是纯内核 + 7 个工具，没有任何 ctx.on('session/event')，
  // 记忆不会从真实对话里长出来——七层/检索/时间戳全是空转。
  // 这里复用老引擎的抓取模式：只收真人输入 → 剥掉桥接模板/代码块/凭据 →
  // turn/end 写入浅层，带时间戳、会话 id、来源。工作会话按 cwd 分到 work，其余 emotional。
  let captureOff = () => {}
  let lastSid = ''
  try {
    if (typeof ctx.on !== 'function') throw new Error('ctx.on 不可用')
    const buffers = new Map()
    const MAX_BUF = 12000
    const MAX_ASST = 8000
    /** 每轮最多写多少条 assistant 记忆（防一轮工具循环炸出一堆条目）。 */
    const MAX_ASST_WRITE = 6
    const takeText = (blocks) => {
      if (typeof blocks === 'string') return blocks.trim()
      if (!Array.isArray(blocks)) return ''
      return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text).join('\n').trim()
    }
    // bridge-strip v2 (2026-12-01): QQ 桥接的提示词以【现在】开头，旧逻辑只认【当前时间】+【提醒】，
    // 结果整块人设卡/记忆卡被当成对话写进记忆库。新版从【本次消息快照】的 JSON 里取真实文本。
    const RE_BRIDGE = new RegExp('^\u3010(\u73b0\u5728|\u5f53\u524d\u65f6\u95f4)\u3011')
    const RE_BRIDGE2 = new RegExp('^\u3010\u4e3b\u52a8\u627e\u4e3b\u4eba')
    const MARK_SNAP = '\u3010\u672c\u6b21\u6d88\u606f\u5feb\u7167\u3011'
    const MARK_WAKE = '\n\u3010\u5524\u9192\u3011'
    const stripBridge = (t) => {
      const a = RE_BRIDGE.test(t)
      if (a) {
      } else {
        const b = RE_BRIDGE2.test(t)
        if (!b) return t
      }
      const i = t.indexOf(MARK_SNAP)
      if (i < 0) return ''
      const j = t.indexOf('\n', i)
      if (j < 0) return ''
      let rest = t.slice(j + 1).trim()
      const k = rest.indexOf(MARK_WAKE)
      if (k >= 0) rest = rest.slice(0, k).trim()
      try {
        const o = JSON.parse(rest)
        const arr = Array.isArray(o.messages) ? o.messages : []
        const texts = []
        for (const m of arr) {
          if (!m) continue
          const raw = m.text
          const x = String(raw ? raw : '').trim()
          if (x) texts.push(x)
        }
        if (texts.length) return texts.join('\n')
      } catch (e) {}
      return ''
    }
    const stripFences = (t) => t.includes('```')
      ? t.replace(/```[\s\S]*?```/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : t
    const looksLikeSecret = (t) => /密码|口令|token|api[_-]?key|secret|私钥|密钥|password|bearer/i.test(t)
    // 域判定统一入口（2026-12-03）：路径判据交给 v2-aiscope 的 classifyByPath，
    // 完整判定（内容 → 路径 → emotional）走 classifyDeterministic。
    const classifyDomain = (cwd) => classifyByPath(cwd).domain
    // ── 捕获范围（2026-12-02 主人授权）────────────────────────────────
    // 主人要能「选择会话或工作区进行记忆录入」。本配置段 captureScope 定义范围：
    //   mode: 'all'      → 全部会话都录（缺省，行为不变）
    //          'allow'   → 只有白名单里的才录
    //          'deny'    → 白名单里的不录，其余都录
    //   sessions:  会话 id（精确 / 前缀*）
    //   workspaces: 工作区 cwd 路径（前缀匹配，含路径分隔符的条目按路径判）
    // 配置来源：~/.dsh/memory-tiers/config.json 的 captureScope 段。
    // 取不到任何配置时按 'all' 处理——不改变既有行为。
    const CAPSCOPE = (() => {
      try {
        const c = JSON.parse(readFileSync(join(dshHome(), 'memory-tiers', 'config.json'), 'utf8').replace(/^\uFEFF/, ''))
        const s = c && c.captureScope
        if (!s || typeof s !== 'object') return { mode: 'all', sessions: [], workspaces: [] }
        const mode = (s.mode === 'allow' || s.mode === 'deny') ? s.mode : 'all'
        const arr = (v) => Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []
        return { mode, sessions: arr(s.sessions), workspaces: arr(s.workspaces) }
      } catch (e) { return { mode: 'all', sessions: [], workspaces: [] } }
    })()
    const matchesScope = (sid, cwd) => {
      if (CAPSCOPE.mode === 'all') return true
      const s = String(sid || '')
      const c = String(cwd || '')
      const hit = (list, isPath) => list.some((raw) => {
        if (raw.endsWith('*')) {
          const pre = raw.slice(0, -1)
          return !!pre && (s.startsWith(pre) || (isPath && c.startsWith(pre)))
        }
        if (isPath) return !!c && (c === raw || c.startsWith(raw))
        return raw === s
      })
      const on = hit(CAPSCOPE.sessions, false) || hit(CAPSCOPE.workspaces, true)
      return CAPSCOPE.mode === 'allow' ? on : !on
    }
    // ── 心情自动抽取（2026-12-01 补）──
    // 只读这一轮的 user + assistant 文本，判出情绪就 writeMood 一条。
    // 方案甲：纯规则，零 await、零网络，异常全吞，绝不影响 turn/end。
    const moodAuto = createMoodAutoWriter({
      mem,
      logger: (m) => { try { mem.log && mem.log(m) } catch {} },
    })
    // ── 情绪分离（2026-12-01 补）──
    // 浅层原来存的是整段对话原文，情绪颗粒混在长文里检索不到。
    // 这里把「谁有什么情绪、因为什么」挑出来单独成条，仍然写 tier=shallow，
    // 只用 source='emotion-split' 区分，不动 tier 枚举、不动分层与压缩。
    const emotionSplit = createEmotionSplitter({
      mem,
      logger: (m) => { try { mem.log && mem.log(m) } catch {} },
      syncFile: join(dir, 'emotion-split-dedup.json'),
    })

    // 宿主 LLM 通道（2026-12-03 修）：旧代码硬传 sessionCaller:null，
    // 于是 aiScope.mode='session' 这条通道永远是死路（classifyByAi 直接回落关键词）。
    // 这里真的把 ctx.get('llm') 接上：listProviders 选一个 provider，llm.stream 取文本。
    // 15 秒上限 + 全异常吞掉：AI 判域只是加分项，绝不能卡住 turn/end。
    const makeSessionCaller = (ctx) => {
      try {
        const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null
        if (!llm || typeof llm.stream !== 'function') return null
        const prov = (typeof llm.listProviders === 'function' ? llm.listProviders() : [])
          .find(p => p && p.id && p.id !== 'lingshu-whitebox')
        if (!prov) return null
        return async (prompt) => {
          const run = (async () => {
            const stream = llm.stream({
              provider: prov.id,
              model: prov.model ?? prov.id,
              messages: [{ role: 'user', content: [{ type: 'text', text: String(prompt || '') }] }],
              maxTokens: 120,
            })
            let out = ''
            for await (const chunk of stream) {
              if (typeof chunk?.text === 'string' && chunk.type !== 'reasoning-delta') out += chunk.text
              if (out.length > 2000) break
            }
            return out
          })()
          const timer = new Promise((resolve) => setTimeout(() => resolve(null), 15000))
          return await Promise.race([run, timer])
        }
      } catch { return null }
    }

    const flush = async (sid, sessionObj) => {
      const buf = buffers.get(sid)
      if (!buf || (!buf.user.length && !buf.asst.length)) { buffers.delete(sid); return }
      buffers.delete(sid)
      const cwd = sessionObj?.header?.cwd || sessionObj?.cwd || ''
      const at = Date.now()
      const sidStr = String(sid || '')
      // ── 域判定（2026-12-03 重做）────────────────────────────────────
      // 旧实现的三个硬伤（都实测确认过，不是推测）：
      //   ① config.json 里根本没有 aiScope 段 → getAiScope() 返回 enabled:false
      //      → 整个 AI 分支从不进入（v2.log 里一条 AISCOPE 日志都没有）；
      //   ② 唯一能判出「插件/通道/设置页」的 classifyByKeyword 被关在这个分支里 → 死代码；
      //   ③ 真正生效的只剩 classifyDomain(cwd) 的硬编码白名单（紫轩工作区 / 项目|project），
      //      而本机真正的工作会话跑在 …\deepseek-harness\default-workspace\… 下，
      //      白名单一个都不匹配 → 工作对话全被判进 emotional。
      // 新实现：确定性判据（内容信号 → 路径信号）常驻生效；
      //          AI 只在「真的可用」时叠加（api 通道，或已接上宿主 llm 的 session 通道），
      //          AI 失败/低置信一律回落确定性判据，绝不丢消息。
      const scope = getAiScope()
      const userText = buf.user.join('\n')
      const det = classifyDeterministic(userText, cwd)
      let domain = det.domain
      let viaNote = 'det:' + det.via
      if (scope.enabled) {
        try {
          const caller = scope.mode === 'session' ? makeSessionCaller(ctx) : null
          if (scope.mode === 'api' || caller) {
            const verdict = await classifyByAi(userText, scope, { sessionCaller: caller })
            if (verdict && verdict.via === 'ai') {
              domain = verdict.domain
              viaNote = 'ai:' + verdict.confidence
            } else {
              viaNote += '+aifail(' + (verdict && verdict.error ? 'err' : 'lowconf') + ')'
            }
          } else {
            viaNote += '+ainochan'
          }
        } catch (e) { viaNote += '+aierr' }
      }
      mem.log && mem.log('AISCOPE ' + sidStr.slice(0, 12) + ' ' + viaNote + ' -> ' + domain)

      // ① 先抽心情：拿本轮用户话优先，判不出再看我这边的回复。
      //    放在写浅层之前，任何一步失败都不影响后面的记忆写入。
      try {
        // 2026-12-19 主人明确：此刻心情是紫轩自己的，不是分析主人的对话去判主人情绪。
        // 旧实现 userText 优先→判的是主人心情，且 text 用紫轩回复→事件与心情割裂。
        // 改为只用紫轩自己的回复（assistantText）判心情。
        // 2026-12-20：判她自己的心情前，把她的回复里“复述主人原话”的片段剥掉，
        // 否则复述主人的话会被当成她自己的情绪（主人反馈：心情像是跟着主人话走）。
        const ownerAll = buf.user.join('\n');
        const stripEcho = (txt) => {
          let o = String(txt || '');
          const chunks = ownerAll.split(/[\s，。！？、；：,.!?;:\n]+/).filter((x) => x.length >= 2).sort((a2, b2) => b2.length - a2.length);
          for (const c of chunks) o = o.split(c).join(' ');
          return o;
        };
        const mr = moodAuto.consider({
          sessionId: sidStr,
          userText: '',
          assistantText: stripEcho(buf.asst.join('\n')),
        })
        // 2026-12-19：DSH 界面会话没有 QQ 桥的每轮 recordEmotion，此刻心情一直停在旧值。
        // 这里把每轮抽到的心情同步进 channels-emotion.json（换设备也随 memory-v2 走）。
        if (mr && mr.written === true && mr.mood) {
          try {
            const lastAsst = buf.asst.length ? buf.asst[buf.asst.length - 1] : ''
            recordEmotion({ mood: mr.mood, intensity: mr.intensity, text: String(lastAsst || mr.text || '').slice(0, 160), source: 'auto-turn' })
          } catch (e2) { /* 同步此刻心情失败不影响记忆写入 */ }
        }
      } catch (e) { ctx.logger?.warn?.('[memory-v2] 心情抽取失败（已忽略）: ' + e.message) }

      // ② 情绪分离前置：净化。剥掉整段提示词/人设卡/记忆卡转储（长度阈值 + 特征串双重判定），
      //    模板里若带【本次消息快照】就把真实对话捷取出来，否则整条丢弃。
      //    净化结果同时供下面写浅层用；情绪颗粒在写浅层之后单独落盘。
      const cleaned = []
      try {
        for (const raw of buf.user) {
          const san = emotionSplit.sanitize(raw)
          if (san.dropped) {
            mem.log && mem.log('SPLIT-DROP ' + domain + ' len=' + String(raw || '').length + ' ' + san.reason)
            continue
          }
          if (san.salvaged) mem.log && mem.log('SPLIT-SALVAGE ' + domain + ' ' + san.reason)
          cleaned.push(san.text)
        }
      } catch (e) {
        // 净化这一路挂了就退回原文本，绝不因此丢掉真实对话
        for (const raw of buf.user) cleaned.push(String(raw || ''))
        ctx.logger?.warn?.('[memory-v2] 情绪净化失败（已退回原文）: ' + e.message)
      }

      // ③ 再写浅层（语义不变：仍只记真人输入，只是先过了模板净化）
      for (const raw of cleaned) {
        let text = stripFences(raw).slice(0, 2000)
        // TEMPLATE-GUARD: 写入浅层前的最后一道闸，防止提示词/人设卡混进 session/event
        if (text.length >= 400) {
          if (emotionSplit.detectTemplate(text).template) {
            continue
          }
        }
        if (text.length < 3 || looksLikeSecret(text) || looksLikeMemoryNoise(text) || looksLikeThoughtLeak(text)) continue
        if (domain === 'work' && !worthRecordingForWork(text)) { mem.log && mem.log('WORK-SKIP ' + String(text).slice(0,40)); continue }
        if (domain === 'emotional') {
          const distilled = distillEmotionalText(text)
          if (!distilled) { mem.log && mem.log('EMO-DISTILL-SKIP ' + String(text).slice(0,40)); continue }
          if (distilled !== text) { mem.log && mem.log('EMO-DISTILL ' + text.length + '->' + distilled.length); text = distilled }
        }
        if (text.length < 15 && /^(好的?|收到|明白了?|嗯+|哦+|行[吧的]?|是的?|OK|ok)[。！!～~。.\s]*$/.test(text)) continue
        // 无信息量极短应答（<15字）不入库
        // 2026-12-08 superagent 模式：worker 会话只留「问题-处理-结果-经验」结论，过程旁白不进记忆。
        const fromWorker = isWorkerSession(sidStr);
        if (fromWorker && !worthRecordingForWork(text)) {
          mem.log && mem.log('WORKER-SKIP ' + String(text).slice(0, 40));
          continue;
        }
        // 2026-12-08：按句拆分逐块判域 —— 同一句话里聊天和活混着时，各自归位。
        try {
          const blocks = splitByDomain(text, domain)
          for (const blk of blocks) {
            const bd = blk.domain === 'work' ? 'work' : 'emotional'
            let bt = blk.text
            if (bt.length < 3) continue
            if (bd === 'work' && !worthRecordingForWork(bt)) { mem.log && mem.log('WORK-SKIP ' + bt.slice(0, 30)); continue }
            if (bd === 'emotional') {
              const dst = distillEmotionalText(bt)
              if (!dst) { mem.log && mem.log('EMO-SKIP ' + bt.slice(0, 30)); continue }
              bt = dst
            }
            if (bt.length < 3) continue
            const r = mem.write({ domain: bd, tier: 'shallow', text: bt, createdAt: at, sessionId: sidStr, source: 'session/event' })
            mem.log && mem.log('CAPTURE ' + bd + ' ' + r.id + (blocks.length > 1 ? ' (split)' : ''))
          }
        } catch (e) { ctx.logger?.warn?.('[memory-v2] 对话写入失败: ' + e.message) }
      }

      // ③-b assistant 侧也落浅层（2026-12-03 修缺陷一：assistant 内容永不落库）──
      //      原来 flush() 只把 buf.user 写进浅层，我这边说的话一条都不进库：
      //      跨会话再读只能读到「他说过什么」，读不到「我怎么答的」，对话链断一半。
      //      source 用 'session/assistant'，与 'session/event' / 'emotion-split' 并列，可单独审计/清理。
      //      守卫全套沿用 user 侧：sanitize 模板净化 → detectTemplate → 密钥过滤 → 长度截断；
      //      工具调用结构不入库（handler 里 takeText 只取 type==='text' 的块）。
      //      开关：config.capture.assistant（默认开），每轮实时读，改完下一轮即生效。
      const capCfg = readMemCfg().capture || {}
      const assistantOn = capCfg.assistant !== false && capCfg.assistantEnabled !== false
      const assistantMax = Math.max(50, Number(capCfg.assistantChars || capCfg.botChars || 400) || 400)
      if (assistantOn && buf.asst.length) {
        let wrote = 0
        for (const raw of buf.asst) {
          if (wrote >= MAX_ASST_WRITE) break
          let text = ''
          try {
            const san = emotionSplit.sanitize(raw)
            if (san.dropped) { mem.log && mem.log('ASST-DROP ' + domain + ' ' + san.reason); continue }
            text = stripFences(san.text).slice(0, assistantMax)
          } catch (e) {
            text = stripFences(String(raw || '')).slice(0, assistantMax)
          }
          if (!text || text.length < 3) continue
          if (emotionSplit.detectTemplate(text).template) { mem.log && mem.log('ASST-TPL ' + domain); continue }
          if (looksLikeSecret(text)) { mem.log && mem.log('ASST-SECRET ' + domain); continue }
          if (looksLikeMemoryNoise(text)) { mem.log && mem.log('ASST-NOISE ' + domain); continue }
          try {
            const r = mem.write({ domain, tier: 'shallow', text, createdAt: at, sessionId: sidStr, source: ASSISTANT_SOURCE })
            mem.log && mem.log('CAPTURE-A ' + domain + ' ' + r.id)
            wrote++
          } catch (e) { ctx.logger?.warn?.('[memory-v2] assistant 写入失败: ' + e.message) }
        }
        mem.log && mem.log('ASST ' + domain + ' wrote=' + wrote + '/' + buf.asst.length)
      }

      // ④ 情绪颗粒单独成条：仍写 tier=shallow，source='emotion-split'，keywords 带情绪词。
      //    2026-12-10 修：只从真实聊天（emotional 域）抽情绪。
      //    work 域/干活会话的指令、规则、技术方案里「搞定/修好了/方案」会误命中情绪词库，
      //    写成「小叶子感到满足(禁止只写搞定…)」这种垃圾，一律跳过。
      //    纯规则零 await、零网络，异常全吞，绝不因为模型服务不可用卡住 turn/end。
      try {
        // 判据用 domain 而非 isWorkerSession：channels.json 的 QQ 绑定已过期，
        // 真实聊天会话会被 isWorkerSession 误判成 worker，用它当闸会误伤真实情绪。
        // 实测干净数据：垃圾全在 work 域，真实聊天情绪全在 emotional 域 → domain 才可靠。
        if (domain === 'emotional') {
          const sp = emotionSplit.consider({ sessionId: sidStr, domain, texts: cleaned, createdAt: at })
          if (sp) {
            if (sp.particles) {
              if (sp.particles.length) {
                const written = sp.written ? sp.written.length : 0
                const dropped = sp.dropped ? sp.dropped.length : 0
                mem.log('SPLIT ' + domain + ' written=' + written + ' dropped=' + dropped)
              }
            }
          }
        } else {
          const worker = isWorkerSession(sidStr) ? 1 : 0
          mem.log('SPLIT-SKIP ' + domain + ' worker=' + worker)
        }
      } catch (e) { ctx.logger?.warn?.('[memory-v2] 情绪分离失败（已忽略）: ' + e.message) }
    }
    const handler = (sessionObj, event) => {
      try {
        const sid = sessionObj?.id || 'default'
        lastSid = String(sid)
        const d = event?.data || {}
        // 捕获范围闸：不在 captureScope 范围内的会话，整段不录（不缓冲、不写）。
        if (!matchesScope(sid, sessionObj?.header?.cwd || sessionObj?.cwd || '')) {
          if (event.type === 'turn/end') buffers.delete(sid)
          return
        }
        if (event.type === 'user/message') {
          // user/message 有多种来源，只有 source.kind === 'user' 是真人在说话
          if (d.source?.kind !== 'user') return
          const t = stripBridge(takeText(d.content ?? d.message?.content))
          if (!t) return
          const buf = buffers.get(sid) || { user: [], asst: [] }
          buf.user.push(t)
          buffers.set(sid, buf)
          const total = buf.user.reduce((n, x) => n + x.length, 0)
          if (total > MAX_BUF || buf.user.length > 40) buf.user.splice(0, buf.user.length - 40)
          return
        }
        // assistant/message：一轮里可能有多条（工具循环），全收，
        // 供 turn/end 时抽心情用；不写进浅层（浅层只记真人输入，维持原语义）。
        if (event.type === 'assistant/message') {
          const t = stripFences(takeText(d.content ?? d.message?.content))
          if (!t) return
          const buf = buffers.get(sid) || { user: [], asst: [] }
          buf.asst.push(t)
          // 只留最后几条，够判语气就行，不让长回复把内存顶满
          const joined = buf.asst.join('\n')
          if (joined.length > MAX_ASST) buf.asst = [joined.slice(-MAX_ASST)]
          if (buf.asst.length > 12) buf.asst.splice(0, buf.asst.length - 12)
          buffers.set(sid, buf)
          return
        }
        if (event.type === 'turn/end') flush(sid, sessionObj)
      } catch (e) { ctx.logger?.warn?.('[memory-v2] session/event 处理异常: ' + e.message) }
    }
    captureOff = ctx.on('session/event', handler)
    ctx.logger?.info?.('[memory-v2] 对话对接已挂载：session/event → v2 浅层 + 每轮心情抽取(auto-turn) + 情绪分离(emotion-split)')
  } catch (e) {
    ctx.logger?.warn?.('[memory-v2] 对话对接挂载失败: ' + e.message)
  }

  // ── 浅→表→深随时间推移（既定淡出机制，原来只在写入时算一次）──
  let promoteTimer = null
  try {
    mem.promoteTiers && mem.promoteTiers()
    promoteTimer = setInterval(() => {
      try { mem.promoteTiers && mem.promoteTiers() }
      catch (e) { ctx.logger?.warn?.('[memory-v2] 分层推移失败: ' + e.message) }
    }, 6 * 60 * 60 * 1000)
    if (promoteTimer.unref) promoteTimer.unref()
    ctx.on('dispose', () => {
      try { if (promoteTimer) clearInterval(promoteTimer); captureOff() } catch { /* 已卸 */ }
    })
  } catch (e) { ctx.logger?.warn?.('[memory-v2] 分层推移挂载失败: ' + e.message) }

  const output = { schema: {}, render: (_a, v) => [{ type: 'text', text: String(v == null ? '' : v) }] }
  const tools = [
    {
      name: 'v2_write',
      description: '写一条记忆到情感或工作领域的六层之一。domain=emotional(情感)/work(工作)；tier=shallow浅层/surface表层/deep深层/short短期约定或工作/long长期约定或工作/key关键(自动加密)。不填tier按时间自动分层；约定类请显式写short或long。',
      parameters: { type: 'object', properties: {
        text: { type:'string', description:'一条独立可读的记忆' },
        domain: { type:'string', description:'emotional 或 work，默认 emotional' },
        tier: { type:'string', description:'shallow/surface/deep/short/long/key' },
        mood: { type:'string', description:'这条记忆当时的心情（可选）' },
        importance: { type:'number', description:'0~1' },
        contentKind: { type:'string', description:'内容来源：chat聊天/video视频/article文章，默认自动判定' },
      }, required: ['text'] }, output,
      async execute(a = {}) {
        const r = mem.write(a)
        return r.ok ? ('已记入 ' + r.domain + '/' + r.tier + (r.encrypted ? '（已加密）' : '') + ' [' + r.id + ']') : ('写入失败：' + r.error)
      },
    },
    {
      name: 'v2_recall',
      description: '核心工作流检索：分析提问→提关键词→全层收集候选(浅/表/深/短期/长期)后统一加权排序，返回 topN 候选与分数明细→按时间戳找关联心情→结合当下思考回复。关键层只回键名提示，明文用 v2_key_get 取。',
      parameters: { type: 'object', properties: {
        query: { type:'string', description:'本轮对话或要回忆的内容' },
        domain: { type:'string', description:'只查某领域 emotional/work，留空两边都查' },
        currentMood: { type:'string', description:'本轮现算的当前心情' },
        keywords: { type:'array', items:{type:'string'}, description:'可指定关键词，留空自动提取' },
        sessionId: { type:'string', description:'当前会话 id，用于把心情精确绑定到这段对话' },
        perTier: { type:'number', description:'每层最多取几个候选，默认2' },
      }, required: ['query'] }, output,
      async execute(a = {}) {
        const r = mem.recall(a.query, a)
        const m = r.memory
        const lines = [
          '关键词：' + (r.keywords.join('、') || '（无）'),
          '检索层：' + (r.layersSearched.join(' → ') || '（未检索）') + (r.exhausted ? '（一路翻到底，没命中）' : ''),
          m ? ('首选记忆 [' + m.id + '] ' + m.domain + '/' + m.tier + (m.encrypted ? '（关键层，明文请用 v2_key_get 取）' : '') + '：' + m.text) : '没找到相关记忆。',
        ]
        if (r.candidates && r.candidates.length > 1) {
          lines.push('其他候选（按匹配度排序）：')
          for (const c of r.candidates.slice(1)) {
            lines.push('  - [' + c.id + '] ' + c.domain + '/' + c.tier + ' 匹配' + c.score + '：' + c.text)
          }
        }
        lines.push(r.mood ? ('当时心情：' + r.mood.mood + '（强度 ' + r.mood.intensity + '）') : '当时心情：无记录')
        lines.push('当前心情：' + (r.currentMood || '未提供'))
        return lines.join('\n') + '\n（候选已按加权排序；关键层明文不要直接说出口）'
      },
    },
    {
      name: 'v2_mood_write',
      description: '往心境层记一条当时的心情，带时间戳，供日后按记忆时间找关联心情。',
      parameters: { type:'object', properties: {
        mood: { type:'string', description:'心情词，如 平静/开心/揪心/疲惫' },
        intensity: { type:'number', description:'强度 0~1' },
        text: { type:'string', description:'为什么是这个心情（可选）' },
        sessionId: { type:'string', description:'当前会话 id，写进去才能和同会话的记忆精确绑定' },
      }, required: ['mood'] }, output,
      async execute(a = {}) {
        const sid = a.sessionId ? a.sessionId : lastSid
        const r = mem.writeMood({ mood: a.mood, intensity: a.intensity, text: a.text, sessionId: sid })
        return '心境已记 [' + r.id + ']：' + a.mood
      },
    },
    {
      name: 'v2_topics',
      description: '分析一段聊天记录提取高频关键词（工作流第一步）。传入一天内的聊天记录文本。',
      parameters: { type:'object', properties: {
        text: { type:'string', description:'一天内的聊天记录文本' },
        limit: { type:'number', description:'返回关键词个数，默认12' },
      }, required: ['text'] }, output,
      async execute(a = {}) {
        const ks = mem.topicsFromDay(a.text, Math.min(30, Number(a.limit) || 12))
        return ks.length ? ('高频关键词：' + ks.join('、')) : '没能提取出关键词。'
      },
    },
    {
      name: 'v2_key_put',
      description: '往关键层存一条高密级信息（账号密码、密钥、人格、主人信息）。DPAPI 加密落盘，用时才取。',
      parameters: { type:'object', properties: {
        key: { type:'string', description:'键名，如 volc-key' },
        value: { type:'string', description:'值' },
        domain: { type:'string', description:'work(默认) 或 emotional' },
      }, required: ['key','value'] }, output,
      async execute(a = {}) {
        const r = mem.keyPut(a.key, a.value, a.domain || 'work')
        return r.ok ? ('已加密存入关键层 [' + r.id + ']：' + a.key) : ('失败：' + r.error)
      },
    },
    {
      name: 'v2_key_get',
      description: '从关键层用时取回一条高密级信息（当场解密）。取完即用，不要写进长期记忆。',
      parameters: { type:'object', properties: {
        key: { type:'string', description:'键名' },
        domain: { type:'string', description:'work(默认) 或 emotional' },
      }, required: ['key'] }, output,
      async execute(a = {}) {
        const it = mem.keyGet(a.key, a.domain || 'work')
        return it ? it.text : '关键层里没有这个键。'
      },
    },
    {
      name: 'v2_stats',
      description: '查看心智记忆的领域×六层分布、心境条数。排查"为什么想不起来"时先调这个。',
      parameters: { type:'object', properties: {} }, output,
      async execute() {
        const s = mem.stats()
        const lines = ['心智记忆分布：']
        for (const k of Object.keys(s.count)) if (s.count[k]) lines.push('  ' + k + ' = ' + s.count[k])
        lines.push('  心境层 = ' + s.mood, '数据目录 ' + s.dir)
        return lines.join('\n')
      },
    },
  ]

  let n = 0
  for (const t of tools) {
    try { ctx.tools.register(t); n++ }
    catch (e) { ctx.logger?.warn?.('[memory-v2] 工具注册失败 ' + t.name + ': ' + e.message) }
  }

  // ── 专属星图：/dsh-memory/v2/star（独立模块 + 自检日志）──
  mountStar({ ctx, dir, mem, logDir })
  try { mountAiScopeRoutes({ ctx, log: (m) => ctx.logger?.info?.('[memory-v2] ' + m) }); ctx.logger?.info?.('[memory-v2] AI 筛选设置路由已挂载 /dsh-memory/v2/aiscope') } catch (e) { ctx.logger?.warn?.('[memory-v2] AI 筛选路由挂载失败: ' + e.message) }

  ctx.logger?.info?.('[memory-v2] 装载完成：' + n + '/' + tools.length + ' 个工具')
}
