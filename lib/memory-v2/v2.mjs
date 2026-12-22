/**
 * v2.mjs - dsh-memory-v2 心智记忆核心 (小叶子 2026-11-30 定案)
 *
 * 两条领域: emotional(情感) / work(工作)
 * 每领域六层: shallow浅层 surface表层 deep深层 short短期 long长期 key关键(加密)
 * 心境层 mood.jsonl: 每次对话当时的心情，按时间戳与记忆关联
 *
 * 关键层用 Windows DPAPI(CurrentUser) 加密: 钥匙跟账户绑死，不另存，用时才取。
 * 检索: 从近到远逐层，命中即停，没中翻到底，最后关键层兜底解密。
 * 本模块不认识 dsh、不联网，只做存储/检索/加密。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { moodAffinity, moodDims } from '../mood-dimensions.js'

export const DOMAINS = Object.freeze({ EMOTIONAL: 'emotional', WORK: 'work' })
export const TIERS = Object.freeze({
  SHALLOW: 'shallow', SURFACE: 'surface', DEEP: 'deep',
  SHORT: 'short', LONG: 'long', KEY: 'key',
})
export const SEARCH_ORDER = [TIERS.SHALLOW, TIERS.SURFACE, TIERS.DEEP, TIERS.SHORT, TIERS.LONG]
export const DAY = 86400000

const TIER_BOUNDS = { shallow: 1, surface: 30 }
const STOP = new Set([
  '的','了','和','是','在','我','你','他','她','它','们','这','那','有','就','不','也','都','而','及','与',
  '把','被','给','对','从','到','说','做','个','啊','吧','呢','吗','哦','嗯','么','呀','嘛','啦','哼',
  '一个','这个','那个','什么','怎么','可以','已经','还是','因为','所以','但是','然后','现在','今天',
  '一下','一些','没有','就是','这样','那样','自己','我们','你们','他们','以及','或者','并且','而且',
  '真的','好像','感觉','觉得','知道','时候','东西','事情','问题','这种','那种',
])

// ============================================================================
// 检索权重与语义近似（2026-12-01 检索补强）
// 调参只动这里；六项权重之和 = 1.0，是"综合分"的配比，不是概率。
//   keyword    0.34 字面命中率仍是最可靠信号，只是不再唯一
//   bigram     0.16 字符二元组覆盖率，兜"说法不同但字面相邻"的近义
//   synonym    0.22 内置近义组，兜"记不住/忘记""学历/大专"这种字面完全不沾的
//   tier       0.10 既定"层级优先"降级成加权项，不再硬截断
//   recency    0.08 新近的更容易被想起
//   importance 0.10 他标过重要的更该被翻出来
// ============================================================================
export const RECALL_WEIGHTS = Object.freeze({
  keyword: 0.34, bigram: 0.16, synonym: 0.22,
  tier: 0.10, recency: 0.08, importance: 0.10,
})

// 层级权重：与 SEARCH_ORDER 同向递减（浅→表→深→短期→长期），
// 保留"越近的层越优先"的原意，但只值 0.10 分，压不过内容本身。
export const TIER_WEIGHT = Object.freeze({
  shallow: 1.0, surface: 0.88, deep: 0.76, short: 0.68, long: 0.60, key: 0.50,
})

// 分层阈值微调：浅层数据量大、噪声多，门槛抬一点；约定层条目少而准，门槛降一点。
export const TIER_THRESHOLD_ADJ = Object.freeze({
  shallow: 0.03, surface: 0, deep: -0.02, short: -0.04, long: -0.04, key: 0,
})

export const RECENCY_HALF_LIFE_DAYS = 45

// 内置近义组：不引外部依赖的"穷人版语义"。
// 只收两字以上的成员，单字（累/忙/钱）误伤太狠，一律不收。
export const SYN_GROUPS = Object.freeze([
  ['忘记', '记不住', '想不起', '忘了', '记不得', '失忆', '断片'],
  ['难受', '不舒服', '难过', '心里堵', '憋屈', '委屈', '低落', '不开心'],
  ['开心', '高兴', '愉快', '舒坦', '乐呵', '兴奋', '美滋滋'],
  ['焦虑', '担心', '紧张', '揪心', '不安', '发慌', '害怕', '忐忑'],
  ['疲惫', '很累', '太累', '累死', '犯困', '没力气', '撑不住'],
  ['很忙', '没空', '抽不出', '事情多'],
  ['生气', '火大', '恼火', '很烦', '烦人', '来气', '暴躁'],
  ['喜欢', '中意', '心动', '在意', '惦记', '放不下'],
  ['讨厌', '反感', '看不惯', '嫌弃'],
  ['工资', '收入', '薪水', '开销', '花钱', '攒钱', '没钱', '缺钱'],
  ['考研', '上岸', '备考', '复习', '刷题', '考公', '考编', '考试'],
  ['学历', '大专', '本科', '学位', '毕业', '在读', '专业', '全日制'],
  ['范围', '边界', '哪些', '包含', '只备份'],
  ['上班', '单位', '公司', '岗位', '干活', '工作'],
  ['读书', '看书', '背单词', '学习', '自学'],
  ['睡觉', '熬夜', '失眠', '作息', '起不来', '早睡'],
  ['吃饭', '外卖', '很饿', '饿了', '做饭'],
  ['健康', '生病', '感冒', '头疼', '身体'],
  ['插件', '扩展', '模块'],
  ['记忆', '记得', '回忆', '想起', '存储'],
  ['备份', '存档', '归档', '存一份'],
  ['报错', '错误', '崩了', '失败', '异常'],
  ['修复', '修好', '解决', '搞定', '跑通', '弄好'],
  ['确认', '核实', '核对', '验证', '查一下'],
  ['约定', '答应', '说好', '承诺', '讲定'],
  ['语音', '录音', '说话'],
  ['记忆', '回忆', '想起', '记住', '忘了'],
  ['主人', '小叶子', '他'], // 谨慎：上下文相关，仅作弱信号
  ['修复', '修好', '解决', '搞定', '跑通', '弄好', '处理'],
  ['重启', '重新启动', '断片', '关掉再开'],
  ['配置', '设置', 'config'],
  ['检索', '搜索', '查询', '召回', '找'],
  ['注入', '插入', '写入', '注入段'],
  ['缓存', 'cache'],
  ['报错', '出错', '异常', '挂了', '崩了'],
  ['测试', '验证', '冒烟', '回归'],
  ['值班', '上班', '工作'],
  ['晚安', '睡了', '休息', '睡觉'],
  ['喜欢', '心动', '在意', '惦记', '放不下', '想他'],
  ['委屈', '难受', '心疼', '不开心', '低落'],
  ['插件', '扩展', '模块', 'plugin'],
  ['权限', '许可', '授权'],
  ['额度', '配额', 'quota'],
  ['数据库', '存储', '落盘'],
  ['联网', '网络', '在线'],
  ['视频', '短片', '片子', '抖音'],
])

function r3(n) { return Number((Number(n) || 0).toFixed(3)) }

// 字符二元组集合（去空白、转小写）。中文按字符切，英文/数字也照样能用。
function bigramSet(s) {
  const t = String(s || '').toLowerCase().replace(/\s+/g, '')
  const out = new Set()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}

// 命中了哪些近义组（返回组下标集合）
function synHits(text) {
  const s = String(text || '')
  const hit = new Set()
  for (let gi = 0; gi < SYN_GROUPS.length; gi++) {
    const g = SYN_GROUPS[gi]
    for (let mi = 0; mi < g.length; mi++) {
      if (s.includes(g[mi])) { hit.add(gi); break }
    }
  }
  return hit
}

// 查询侧分析：关键词 + 查询二元组 + 查询命中的近义组
function analyzeQuery(text, kwsOverride) {
  const raw = String(text || '')
  let kws = Array.isArray(kwsOverride) && kwsOverride.length
    ? kwsOverride.filter(Boolean).slice(0, 60)
    : extractKeywords(raw)
  // extractKeywords 对 <=4 字的整段不做切分，「考研的事」会原样成为一个词，
  // 而原文里只有「考研」，字面永远命中不了。这里在查询侧补一次滑窗展开，
  // 不改 extractKeywords 本身——write() 也在用它生成入库的 keywords，改公共行为会污染写入。
  const expanded = []
  for (const k of kws) {
    if (Array.from(k).length <= 3) { expanded.push(k); continue }
    expanded.push(k)
    for (let i = 0; i < k.length - 1; i++) {
      const w = k.slice(i, i + 2)
      if (!STOP.has(w)) expanded.push(w)
    }
    for (let i = 0; i < k.length - 2; i++) {
      const w = k.slice(i, i + 3)
      if (!STOP.has(w)) expanded.push(w)
    }
  }
  kws = [...new Set(expanded)].slice(0, 60)
  const syn = synHits(raw)
  for (const gi of synHits(kws.join(' '))) syn.add(gi)
  return { text: raw, kws, grams: bigramSet(raw), syn }
}

// 自适应阈值：查询越长，要求它整体命中越多就越不现实，门槛随词数下降。
// 缺陷D 的修法：不再让 0.5 一刀切。
function adaptiveThreshold(kwCount, tier) {
  const base = kwCount <= 2 ? 0.42 : kwCount <= 5 ? 0.36 : kwCount <= 12 ? 0.30 : 0.26
  const adj = TIER_THRESHOLD_ADJ[tier] != null ? TIER_THRESHOLD_ADJ[tier] : 0
  return Math.max(0.18, Math.min(0.72, base + adj))
}

// IDF：一次扫全语料算文档频率，稀有词权重高、高频噪声词权重低（缺陷C）。
// 归一化到 0.5~2.0，避免一个罕见词把整条打分压死。
function buildIdf(scanned, kws) {
  let N = 0
  for (const s of scanned) N += s.items.length
  if (!N) N = 1
  const df = new Map()
  for (const s of scanned) {
    for (const it of s.items) {
      const body = [it.text].concat(it.keywords || []).filter(Boolean).join(' ')
      for (const k of kws) if (body.includes(k)) df.set(k, (df.get(k) || 0) + 1)
    }
  }
  const denom = Math.log(N + 1)
  const idf = new Map()
  for (const k of kws) {
    const d = df.get(k) || 0
    const raw = denom > 0 ? Math.log((N + 1) / (d + 1)) / denom : 0
    idf.set(k, 0.5 + 1.5 * Math.max(0, Math.min(1, raw)))
  }
  // df 一并带出：df=0 的词在整库都不存在，命中恒为 0，留在分母里只会稀释所有候选。
  // 滑窗切出来的「子是/是不/住东」这类碎片正是 df=0，剔除后分数才反映真实匹配度。
  return { idf, df, N }
}

// 单条打分：返回六项明细 + 综合分 + 命中词数
function scoreOne(item, q, ctx) {
  const body = [item.text].concat(item.keywords || []).filter(Boolean).join(' ')
  // 1) 关键词命中率（词长加权 x IDF）
  //    只统计"语料里真的存在"的词：df=0 的滑窗碎片必然命不中，算进分母只会
  //    把每条候选的分数一起压低，掩盖真正命中的那几个实词。
  let hit = 0, total = 0, hits = 0
  const hitLong = []
  for (const k of q.kws) {
    if (ctx.df && (ctx.df.get(k) || 0) === 0) continue
    if (body.includes(k)) hitLong.push(k)
  }
  for (const k of q.kws) {
    if (ctx.df && (ctx.df.get(k) || 0) === 0) continue
    // 长词已命中时，它的短子串整条剔除——分子分母都不算。
    // 只扣分子会把分母撑大，等于双重惩罚：「volc」命中时「vo/ol/lc」还留在分母里，
    // 一条本该满分的记忆会被压到 0.2 以下，直接掉出阈值。
    const covered = hitLong.some((o) => o !== k && o.length > k.length && o.includes(k))
    if (covered) continue
    const len = Array.from(k).length
    const base = len >= 3 ? len : 1
    const idf = ctx.idf.get(k) || 1
    const w = base * idf
    total += w
    if (body.includes(k)) { hit += w; hits++ }
  }
  const keyword = total > 0 ? hit / total : 0
  // 2) bigram 覆盖率：以查询为分母（查询短、正文长），问"查询被覆盖了多少"
  let bigram = 0
  if (q.grams.size) {
    let n = 0
    for (const g of q.grams) if (body.includes(g)) n++
    bigram = n / q.grams.size
  }
  // 3) 近义组命中率
  let synonym = 0
  if (q.syn.size) {
    const bsyn = synHits(body)
    let n = 0
    for (const gi of q.syn) if (bsyn.has(gi)) n++
    synonym = n / q.syn.size
  }
  // 4) 层级 / 5) 时间近因 / 6) 重要性
  const tierW = TIER_WEIGHT[item.tier] != null ? TIER_WEIGHT[item.tier] : 0.5
  const at = Number(item.createdAt) || ctx.now
  const ageDays = Math.max(0, (ctx.now - at) / DAY)
  const recency = Math.exp(-Math.LN2 * ageDays / RECENCY_HALF_LIFE_DAYS)
  const impRaw = Number(item.importance)
  const importance = Number.isFinite(impRaw) ? Math.min(1, Math.max(0, impRaw)) : 0.5
  // 内容相关度单独归一化（三项权重和 = 0.72）：阈值只该判内容，
  // 否则层级/时间/重要性一垫，任何条目都能过线。
  let contentNorm = (RECALL_WEIGHTS.keyword * keyword + RECALL_WEIGHTS.bigram * bigram + RECALL_WEIGHTS.synonym * synonym) / 0.72
  // 证据强度折扣：查询里只有 1~2 个词是"语料里真的存在"的时候，
  // 靠这唯一一个词命中就判高置信是危险的——
  // 实测「量子纠缠拓扑绝缘体超导」只剩「纠缠」有效，于是命中了讲感情"不纠缠"的记忆。
  // 证据单薄就该老实标低置信，交给模型自己判断。
  const validKw = ctx.df ? q.kws.filter((k) => (ctx.df.get(k) || 0) > 0).length : q.kws.length
  const evidenceFactor = validKw >= 3 ? 1 : validKw === 2 ? 0.85 : validKw === 1 ? 0.45 : 1
  if (validKw > 0) contentNorm *= evidenceFactor
  let totalScore =
    RECALL_WEIGHTS.keyword * keyword +
    RECALL_WEIGHTS.bigram * bigram +
    RECALL_WEIGHTS.synonym * synonym +
    RECALL_WEIGHTS.tier * tierW +
    RECALL_WEIGHTS.recency * recency +
    RECALL_WEIGHTS.importance * importance
  const boilerplate = isBoilerplate(item.text)
  if (boilerplate) totalScore *= BOILERPLATE_PENALTY
  // 2026-12-23：心境一致性记忆加成（Bower）——当前心情与记忆当时心情的效价越接近，越容易被想起。
  let moodBoost = 0
  if (ctx && ctx.currentMood && item.mood) {
    const af = moodAffinity(ctx.currentMood, item.mood)
    moodBoost = (af - 0.5) * 0.06
    if (moodBoost > 0.03) moodBoost = 0.03
    if (moodBoost < -0.03) moodBoost = -0.03
    totalScore = Math.max(0, totalScore + moodBoost)
  }
  return { keyword, bigram, synonym, tier: tierW, recency, importance, contentNorm, total: totalScore, hits, boilerplate, validKw, evidenceFactor, moodBoost }
}

// 有没有任何真实相关信号（用来挡掉"只靠层级/时间/重要性凑分"的空条目）
function hasSignal(d) { return d.hits > 0 || d.bigram >= 0.10 || d.synonym > 0 }

// 桥接模板污染条目：整段是系统提示词/时间戳卡片，不是真实对话。
// 之前 stripBridge 只认「【当前时间】」，以「【现在】」开头的整段人设卡被当对话写进了记忆。
// 数据只读不能删，这里在检索侧降权，避免它们靠 bigram 大面积重合霸占前排。
function isBoilerplate(text) {
  const s = String(text || '')
  if (/^【现在】/.test(s) || /^【当前时间】/.test(s)) return true
  if (s.includes('对方最后一次说话') && s.includes('你上一次说话')) return true
  if (s.includes('【当前角色】') || s.includes('【身份底座】')) return true
  return false
}
const BOILERPLATE_PENALTY = 0.55

// 关键层脱敏：只吐键名。没有"键名: 值"格式的，宁可不提示，也绝不吐正文。
// 实测踩到过：关键层里有条目根本不是「键名: 值」，而是整段正文，
// 冒号出现在很后面，取 slice(0, i) 会把大段明文（含凭据）一起吐出来。
// 所以这里加三道闸：短、无换行、无句读，任一不过就只回占位符。
const KEY_LABEL_MAX = 40
function keyLabel(text) {
  const s = String(text || '')
  const i = s.indexOf(':')
  if (i <= 0) return '（该条无键名格式，无法提示键名）'
  const cand = s.slice(0, i).trim()
  if (!cand) return '（该条无键名格式，无法提示键名）'
  if (Array.from(cand).length > KEY_LABEL_MAX) return '（该条键名过长，不提示）'
  if (/[\r\n]/.test(cand)) return '（该条无键名格式，无法提示键名）'
  if (/[。！？；，、]/.test(cand)) return '（该条无键名格式，无法提示键名）'
  return cand
}

/** 内容来源类型判定（2026-12-08）：chat聊天 / video视频 / article文章 / other其他。 */
function classifyContentKind(text, explicit) {
  if (explicit && /^(chat|video|article|other)$/.test(String(explicit))) return String(explicit)
  const t = String(text || '')
  // 视频：B站/抖音/视频链接与特征
  if (/BV[0-9A-Za-z]{10}|av\d{6,}|B站记忆|【视频|抖音(分享|视频|链接)|douyin\.com|bilibili\.com/.test(t)) return 'video'
  // 文章：笔记/文章块/摘要结构
  if (/^【笔记·|^【文章|^【日记/.test(t)) return 'article'
  return 'chat'
}

function uid() { return randomUUID().replace(/-/g, '').slice(0, 10) }

export function extractKeywords(text) {
  const s = String(text || '')
  const out = []
  const segs = s.match(/[\u4e00-\u9fa5]{2,}/g) || []
  for (const seg of segs) {
    if (seg.length <= 4) { if (!STOP.has(seg)) out.push(seg); continue }
    for (let i = 0; i < seg.length - 1; i++) { const w = seg.slice(i, i + 2); if (!STOP.has(w)) out.push(w) }
    for (let i = 0; i < seg.length - 2; i++) { const w = seg.slice(i, i + 3); if (!STOP.has(w)) out.push(w) }
  }
  for (const w of (s.match(/[a-zA-Z][a-zA-Z0-9_-]{1,}/g) || [])) out.push(w.toLowerCase())
  for (const w of (s.match(/\d{4,}/g) || [])) out.push(w)
  const uniq = [...new Set(out.filter((w) => w && w.length >= 2 && !STOP.has(w)))]
  const kept = uniq.filter((w, i) => {
    if (/[a-zA-Z0-9]/.test(w)) return !uniq.some((o, j) => j !== i && o.length > w.length && o.includes(w))
    return true
  })
  // 2026-12-07 修：入库关键词优先 3-4 字整词，两字 bigram 只作兜底。
  // 旧版把所有两字滑窗都塞进 keywords，导致「豆包已全关」→ 豆包/包已/已全/全关，
  // 检索时噪声词把真词淹没、看起来"记不住"。整词命中率远高于碎片。
  const whole = kept.filter((w) => w.length >= 3)
  const chosen = whole.length >= 2 ? whole : kept
  return chosen.slice(0, 24)
}

function atomicWrite(p, body) {
  const tmp = p + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2)
  writeFileSync(tmp, body, 'utf8')
  try { renameSync(tmp, p) } catch (e) { try { unlinkSync(tmp) } catch {} throw e }
}
function readJsonl(p) {
  try {
    return readFileSync(p, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}
function appendJsonl(p, items) {
  if (!items.length) return
  appendFileSync(p, items.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
}

const PS_PROTECT = 'Add-Type -AssemblyName System.Security; $b=[Console]::In.ReadToEnd().Trim(); $d=[Convert]::FromBase64String($b); $e=[System.Security.Cryptography.ProtectedData]::Protect($d,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($e)'
const PS_UNPROTECT = 'Add-Type -AssemblyName System.Security; $b=[Console]::In.ReadToEnd().Trim(); $d=[Convert]::FromBase64String($b); $e=[System.Security.Cryptography.ProtectedData]::Unprotect($d,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($e)'
function runPs(script, input) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(String(r.stderr || 'powershell failed').trim().slice(0, 300))
  return String(r.stdout || '').trim()
}
export function vaultProtect(obj) {
  const plain = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
  return runPs(PS_PROTECT, plain)
}
export function vaultUnprotect(b64) {
  const plain = runPs(PS_UNPROTECT, b64)
  return JSON.parse(Buffer.from(plain, 'base64').toString('utf8'))
}

export function createV2Memory(o = {}) {
  const dir = o.dir || '.memory/v2'
  const cfg = { threshold: Number.isFinite(o.threshold) ? o.threshold : 0.5,
                limit: Number.isFinite(o.limit) ? o.limit : 3, ...(o.cfg || {}) }
  for (const d of [dir, join(dir, 'vault'), join(dir, DOMAINS.EMOTIONAL), join(dir, DOMAINS.WORK)]) {
    try { mkdirSync(d, { recursive: true }) } catch {}
  }
  let audit = () => {}
  if (o.logFile) audit = (s) => { try { appendFileSync(o.logFile, new Date().toISOString() + ' V2 ' + String(s).replace(/[\r\n]+/g, ' ') + '\n', 'utf8') } catch {} }

  const tierPath = (dom, tier) => join(dir, dom, tier + '.jsonl')
  const moodPath = join(dir, 'mood.jsonl')
  const vaultPath = (dom) => join(dir, 'vault', dom + '.enc')

  function autoTier(at, importance) {
    // 2026-12-07 修：层语义从"时间桶"改为"价值分层"。
    // 浅=当日流水；表=有价值（importance>=0.7）或超过30天的沉淀；深=长期精华（importance>=0.85 且超过30天）。
    // 重要性缺失时按 0.5 处理（v2_write 默认），走时间桶，行为与旧版兼容。
    const imp = Number.isFinite(Number(importance)) ? Number(importance) : 0.5
    const days = (Date.now() - at) / DAY
    // 价值修正：高价值提前晋升（不受时间桶约束），低价值不降级（保持时间桶沉淀）
    if (imp >= 0.85 && days > TIER_BOUNDS.surface) return TIERS.DEEP
    if (imp >= 0.7) return TIERS.SURFACE
    // 时间桶兜底：与旧版一致（1天内浅、30天内表、更老深）
    if (days <= TIER_BOUNDS.shallow) return TIERS.SHALLOW
    if (days <= TIER_BOUNDS.surface) return TIERS.SURFACE
    return TIERS.DEEP
  }
  function normDomain(d) { return d === DOMAINS.WORK ? DOMAINS.WORK : DOMAINS.EMOTIONAL }
  function normTier(t) { return Object.values(TIERS).includes(t) ? t : null }

  function writeVault(dom, items) { atomicWrite(vaultPath(dom), vaultProtect({ version: 1, at: Date.now(), items })) }
  function readVault(dom) {
    const p = vaultPath(dom)
    if (!existsSync(p)) return []
    try {
      const j = vaultUnprotect(readFileSync(p, 'utf8').trim())
      return Array.isArray(j && j.items) ? j.items : []
    } catch (e) { audit('VAULT_DECRYPT_FAIL ' + dom + ' ' + e.message); return [] }
  }

  function write(a = {}) {
    const dom = normDomain(a.domain)
    const at = Number(a.createdAt) > 0 ? Number(a.createdAt) : Date.now()
    const tier = normTier(a.tier) || autoTier(at, a.importance)
    const text = String(a.text || '').trim()
    if (!text) return { ok: false, error: 'text 不能为空' }
    const item = {
      id: uid(), domain: dom, tier, text,
      contentKind: classifyContentKind(text, a.contentKind),
      keywords: Array.isArray(a.keywords) ? a.keywords : extractKeywords(text),
      mood: String(a.mood || ''), createdAt: at,
      source: String(a.source || ''), sessionId: String(a.sessionId || ''),
      deadline: a.deadline != null ? a.deadline : null,
      importance: Number.isFinite(Number(a.importance)) ? Number(a.importance) : 0.5,
    }
    // 2026-12-23：写入时把当时情绪映射成「情绪标号」(valence/arousal)——检索可按心境一致性再排序
    try { const md = moodDims(item.mood || ''); if (item.mood) item.valence = md.v; if (item.mood) item.arousal = md.a; } catch {}
    if (tier === TIERS.KEY) {
      const all = readVault(dom); all.push(item); writeVault(dom, all)
      audit('WRITE_KEY ' + dom + ' ' + item.id)
      return { ok: true, id: item.id, domain: dom, tier, encrypted: true }
    }
    appendJsonl(tierPath(dom, tier), [item])
    audit('WRITE ' + dom + '/' + tier + ' ' + item.id)
    return { ok: true, id: item.id, domain: dom, tier }
  }

  function writeMood(a = {}) {
    const item = {
      id: uid(), mood: String(a.mood || '平静'),
      intensity: Number.isFinite(Number(a.intensity)) ? Number(a.intensity) : 0.5,
      text: String(a.text || ''), createdAt: Number(a.createdAt) > 0 ? Number(a.createdAt) : Date.now(),
      source: String(a.source || ''), sessionId: String(a.sessionId || ''),
    }
    appendJsonl(moodPath, [item])
    return { ok: true, id: item.id }
  }
  // 心情按时间戳绑定记忆：默认只认 ±windowMs（10 分钟）内的最近一条；
  // 同一会话优先，粒度定在"这条记忆写下的当下"（缺陷③）。
  function findMoodNear(ts, windowMs, sessionId) {
    const all = readJsonl(moodPath)
    if (!all.length) return null
    const win = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : 10 * 60 * 1000
    let best = null, bd = Infinity, bestSame = false
    for (const m of all) {
      const d = Math.abs((m.createdAt || 0) - ts)
      if (d > win) continue
      const same = !!sessionId && m.sessionId === sessionId
      if (best === null || (same && !bestSame) || (same === bestSame && d < bd)) {
        best = m; bd = d; bestSame = same
      }
    }
    if (!best) return null
    return { mood: best.mood, intensity: best.intensity, at: best.createdAt, deltaMs: bd, text: best.text, sessionId: best.sessionId || '' }
  }
  function recentMoods(limit = 8) {
    return readJsonl(moodPath).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, limit)
  }

  // 只按记忆正文与写入时提取的关键词打分；心情词是元信息，不参与匹配，
  // 否则"揪心/平静"这类高频短词会让字面相同、语义不同的记忆误命中（缺陷①）。
  // 现在它只算"关键词"这一项（供老调用方按单值用），综合分见 scoreOne。
  function matchScore(item, kws) {
    const q = analyzeQuery(kws.join(' '), kws)
    return scoreOne(item, q, { idf: new Map(), df: new Map(), now: Date.now() }).contentNorm
  }
  // 关键层兜底用：按综合分取最高，且必须真有内容信号（不是靠层级/时间凑分）
  function bestIn(list, kws) {
    const q = analyzeQuery(kws.join(' '), kws)
    const ctx = { idf: new Map(), df: new Map(), now: Date.now() }
    let best = null, bs = 0
    for (const it of list) {
      const d = scoreOne(it, q, ctx)
      if (!hasSignal(d)) continue
      if (d.total > bs) { bs = d.total; best = it }
    }
    return best ? { item: best, score: bs } : null
  }

  // 召回（2026-12-01 重写）：
  //   旧版"浅→表→深→短→长，某层一命中就 break"，浅层噪声会盖掉深层的真答案（缺陷B）。
  //   新版每层每领域各收 top-perTier 条，全部汇总后统一按综合分排序，取 top-N 交给模型自己挑。
  //   "层级优先"从硬截断降级成排序里的一项加权（TIER_WEIGHT × 0.10）。
  //   一个候选都没有才查关键层；关键层只回键名提示，明文永远不出。
  function recall(query, opts = {}) {
    const q = analyzeQuery(query, opts.keywords)
    const kws = q.kws
    // 2026-12-07 修3b：domain 自适应——查询含技术信号时 work 优先，emotional 结果降权而非排除。
    let domains = opts.domain ? [normDomain(opts.domain)] : [DOMAINS.EMOTIONAL, DOMAINS.WORK]
    const WORK_HINT = /插件|通道|配置|代码|脚本|接口|报错|部署|重启|端口|日志|派发|桥接|npm|api|token|config|debug|端口|测试|函数|重构|迁移/i
    const domainBias = (!opts.domain && WORK_HINT.test(String(query || ''))) ? DOMAINS.WORK : null
    if (domainBias) domains = [DOMAINS.WORK, DOMAINS.EMOTIONAL] // work 优先扫描
    const perTier = Math.max(1, Math.min(10, Number(opts.perTier) || 3))
    const topN = Math.max(1, Math.min(10, Number(opts.topN) || 5))
    const layers = []
    const scanned = []

    for (const tier of SEARCH_ORDER) {
      for (const dom of domains) {
        layers.push(dom + '/' + tier)
        scanned.push({ domain: dom, tier, items: readJsonl(tierPath(dom, tier)) })
      }
    }
    // IDF 要一次看全语料才有意义（缺陷C）：先扫一遍算词频，再逐条打分。
    const ctx = { now: Date.now(), ...buildIdf(scanned, kws), currentMood: opts.currentMood || '' }

    // 每层每领域各取 top-perTier，候选带完整分数明细
    const merged = []
    const perLayer = []
    for (const s of scanned) {
      const scored = []
      for (const it of s.items) {
        const d = scoreOne(it, q, ctx)
        if (!hasSignal(d)) continue
        if (opts.contentKind && (it.contentKind || 'chat') !== opts.contentKind) continue
        const bias = (domainBias && s.domain !== domainBias) ? 0.85 : 1
      scored.push({ item: it, domain: s.domain, tier: s.tier, detail: d, bias })
      }
      scored.sort((a, b) => ((b.detail.total * (b.bias || 1)) - (a.detail.total * (a.bias || 1))) || ((b.item.createdAt || 0) - (a.item.createdAt || 0)))
      const top = scored.slice(0, perTier)
      if (top.length) perLayer.push({ layer: s.domain + '/' + s.tier, kept: top.length, of: scored.length })
      for (const c of top) merged.push(c)
    }
    merged.sort((a, b) => (b.detail.total - a.detail.total) || ((b.item.createdAt || 0) - (a.item.createdAt || 0)))

    // 自适应阈值（缺陷D）：按查询词数定基准，再按层微调；判的是"内容相关度"，
    // 不含层级/时间/重要性那部分，否则时间分一垫谁都过线。
    const thrOf = (tier) => (Number.isFinite(opts.threshold) ? Number(opts.threshold) : adaptiveThreshold(kws.length, tier))
    const passed = merged.filter((c) => c.detail.contentNorm >= thrOf(c.tier))
    let lowConfidence = false
    let picked = passed.slice(0, topN)
    // 一条都过不了阈值也别回空：给最高分的 top-3，明确标成低置信（目标4的兜底）
    if (!picked.length && merged.length) {
      picked = merged.slice(0, Math.min(3, topN))
      lowConfidence = true
    }

    let keyHit = null
    const wantKey = opts.includeKey !== false && picked.length === 0
    if (wantKey) {
      // 关键层也要有自己的 IDF：用空 Map 会让碎片词全留在分母里，
      // 「volc key 是多少」这种查询就被「vo/ol/lc/是多少」稀释到命中不了。
      const keyScanned = domains.map((dom) => ({ domain: dom, tier: TIERS.KEY, items: readVault(dom) }))
      const keyCtx = { now: ctx.now, ...buildIdf(keyScanned, kws) }
      for (const s2 of keyScanned) {
        const dom = s2.domain
        layers.push(dom + '/' + TIERS.KEY)
        let best = null, bs = 0
        for (const it of s2.items) {
          const d = scoreOne(it, q, keyCtx)
          if (!hasSignal(d)) continue
          if (d.contentNorm < thrOf(TIERS.KEY)) continue
          if (d.total > bs) { bs = d.total; best = it }
        }
        if (best) { keyHit = { item: best, score: bs, domain: dom, tier: TIERS.KEY }; break }
      }
    }

    const detail = (d) => ({
      keyword: r3(d.keyword), bigram: r3(d.bigram), synonym: r3(d.synonym), moodBoost: r3(d.moodBoost || 0),
      tier: r3(d.tier), recency: r3(d.recency), importance: r3(d.importance),
      content: r3(d.contentNorm), hits: d.hits, validKw: d.validKw, evidence: r3(d.evidenceFactor),
    })
    const pack = (c) => {
      const mood = findMoodNear(c.item.createdAt, opts.moodWindowMs, c.item.sessionId)
      return {
        id: c.item.id, domain: c.domain, tier: c.tier, text: c.item.text,
        createdAt: c.item.createdAt, keywords: c.item.keywords, contentKind: c.item.contentKind || 'chat',
        score: r3(c.detail.total), scoreDetail: detail(c.detail),
        threshold: r3(thrOf(c.tier)),
        // 单点证据（查询里只剩 1 个词在语料中存在）一律标低置信：
        // 「量子纠缠拓扑绝缘体超导」只剩「纠缠」有效，命中的却是讲感情"不纠缠"的记忆。
        // 这种巧合不该被当成高置信答案，交给模型自己判断。
        lowConfidence: c.detail.contentNorm < thrOf(c.tier) || c.detail.validKw === 1,
        encrypted: c.tier === TIERS.KEY, mood,
      }
    }
    const candidates = picked.map(pack)
    const keyMemory = keyHit ? {
      id: keyHit.item.id, domain: keyHit.domain, tier: TIERS.KEY,
      // 只吐键名，绝不吐值：没有"键名: 值"格式的连键名都不猜（目标6，不可动）
      text: '（关键层有匹配项：键名「' + keyLabel(keyHit.item.text) + '」，请用 v2_key_get 取值；明文不随召回返回）',
      createdAt: keyHit.item.createdAt, keywords: [],
      score: r3(keyHit.score), scoreDetail: null,
      threshold: r3(thrOf(TIERS.KEY)), lowConfidence: false,
      encrypted: true, mood: null,
    } : null
    const hit = candidates.length > 0 || !!keyMemory
    const chosen = candidates[0] || null
    return {
      keywords: kws,
      memory: keyMemory ? keyMemory : chosen,
      candidates,
      mood: chosen ? chosen.mood : null,
      currentMood: opts.currentMood ? opts.currentMood : null,
      layersSearched: layers,
      exhausted: !hit,
      keyUsed: !!keyMemory,
      // 以下为本次新增，只增不删（向后兼容）
      lowConfidence: lowConfidence || (chosen ? !!chosen.lowConfidence : false),
      perLayer,
      thresholds: { base: r3(adaptiveThreshold(kws.length, TIERS.SURFACE)), byTier: Object.fromEntries(Object.values(TIERS).map((t) => [t, r3(thrOf(t))])) },
      weights: RECALL_WEIGHTS,
      params: { perTier, topN, keywordCount: kws.length, synGroupsHit: q.syn.size },
    }
  }


function topicsFromDay(dayText, limit = 12) {
    // extractKeywords 已去重，原实现再数词频恒为 1；改为按原文出现次数计频。
    const kws = extractKeywords(dayText)
    const s = String(dayText || '')
    const freq = new Map()
    for (const k of kws) {
      let n = 0, idx = 0
      while ((idx = s.indexOf(k, idx)) !== -1) { n++; idx += k.length }
      freq.set(k, n)
    }
    return [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
      .slice(0, limit).map((x) => x[0])
  }
  function list(dom, tier, limit = 50) {
    const d = normDomain(dom), t = normTier(tier)
    const items = t === TIERS.KEY ? readVault(d) : readJsonl(tierPath(d, t || TIERS.SHALLOW))
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, limit)
  }
  function stats() {
    const count = {}
    for (const dom of Object.values(DOMAINS)) {
      for (const tier of Object.values(TIERS)) {
        count[dom + '/' + tier] = tier === TIERS.KEY ? readVault(dom).length : readJsonl(tierPath(dom, tier)).length
      }
    }
    return { dir, count, mood: readJsonl(moodPath).length }
  }

  function keyPut(key, value, domain = DOMAINS.WORK) {
    return write({ domain, tier: TIERS.KEY, text: key + ': ' + value, importance: 0.95, source: 'key-put' })
  }
  function keyGet(key, domain = DOMAINS.WORK) {
    const prefix = key + ':'
    return readVault(normDomain(domain)).find((it) => String(it.text || '').startsWith(prefix)) || null
  }

  // 浅→表→深真正随时间推移。
  // 原来 autoTier 只在写入那一刻算一次，进了 shallow.jsonl 就永远躺在浅层，
  // 「随时间淡出」是空转。这里按 createdAt 的年龄把条目搬到当前应有的层，
  // 边界仍用既定规则（<=1天浅、<=30天表、>30天深），不新增遗忘模块。
  function promoteTiers() {
    const moved = { shallow: 0, surface: 0, deep: 0 }
    for (const dom of Object.values(DOMAINS)) {
      const buckets = {
        [TIERS.SHALLOW]: readJsonl(tierPath(dom, TIERS.SHALLOW)),
        [TIERS.SURFACE]: readJsonl(tierPath(dom, TIERS.SURFACE)),
        [TIERS.DEEP]: readJsonl(tierPath(dom, TIERS.DEEP)),
      }
      let changed = false
      for (const from of [TIERS.SHALLOW, TIERS.SURFACE, TIERS.DEEP]) {
        const keep = []
        for (const it of buckets[from]) {
          const to = autoTier(Number(it.createdAt) || Date.now(), it.importance)
          if (to !== from) {
            // 2026-12-07 修：晋升质量闸。低 importance 且关键词稀薄的条目不该熬天数就进表层。
            // 真实经历源（情绪分离/ soul 迁移 / 通道联动 / 显式 key）豁免——它们是记忆主体。
            const trusted = /^(emotion-split|soul-migrate|channels-link|key-put)/.test(String(it.source || ''))
            const imp = Number.isFinite(Number(it.importance)) ? Number(it.importance) : 0.5
            const kwCount = Array.isArray(it.keywords) ? it.keywords.length : 0
            const lowQuality = !trusted && imp < 0.35 && kwCount < 2
            if (lowQuality && to !== TIERS.SHALLOW) {
              // 停在浅层，不往上抬；记一条审计便于日后回收
              keep.push(it)
              audit('PROMOTE-SKIP ' + dom + ' lowQuality ' + it.id)
              continue
            }
            it.tier = to  // 2026-12-07 修：晋升必须同步改 tier 字段，否则文件内容与字段错配
            buckets[to].push(it); moved[to]++; changed = true
          } else keep.push(it)
        }
        buckets[from] = keep
      }
      if (!changed) continue
      for (const t of [TIERS.SHALLOW, TIERS.SURFACE, TIERS.DEEP]) {
        const rows = buckets[t]
        atomicWrite(tierPath(dom, t), rows.length ? rows.map((x) => JSON.stringify(x)).join('\n') + '\n' : '')
      }
      audit('PROMOTE ' + dom + ' ' + JSON.stringify(moved))
    }
    return moved
  }

  // 日期感知日记检索（2026-12-08）：查询含日期词时，扫 emotional/long 的日记条目，
  // 返回日期最贴近的最多3条日记正文（供注入段补充）。
  function searchDiaryByRecency(query) {
    const q = String(query || '')
    const out = []
    const rows = readJsonl(tierPath(DOMAINS.EMOTIONAL, TIERS.LONG))
    const diaries = rows.filter((o) => /soul(-migrate)?:diary:/.test(String(o.source || '')))
    // 相对日期 → 天数偏移
    const offsets = []
    if (/昨天|昨日/.test(q)) offsets.push(1)
    if (/前天/.test(q)) offsets.push(2)
    if (/今天|今日/.test(q)) offsets.push(0)
    if (/大前天/.test(q)) offsets.push(3)
    if (/上周/.test(q)) offsets.push(7, 8, 9, 10, 11, 12, 13)
    if (/这周|本周/.test(q)) offsets.push(0, 1, 2, 3, 4, 5, 6)
    if (/最近|这几天/.test(q)) offsets.push(0, 1, 2, 3, 4, 5, 6, 7)
    // 显式日期（2026-12-05 / 12月5日）
    const dateRe = /(\d{4})-(\d{1,2})-(\d{1,2})|(?:(\d{1,2})月(\d{1,2})[日号])/
    const dm = q.match(dateRe)
    const wantKeys = new Set()
    const now = Date.now()
    for (const off of offsets) {
      const d = new Date(now - off * DAY)
      wantKeys.add(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'))
    }
    if (dm) {
      const y = dm[1] ? Number(dm[1]) : new Date(now).getFullYear()
      const mo = dm[2] ? Number(dm[2]) : Number(dm[4])
      const da = dm[3] ? Number(dm[3]) : Number(dm[5])
      if (y && mo && da) wantKeys.add(y + '-' + String(mo).padStart(2, '0') + '-' + String(da).padStart(2, '0'))
    }
    if (!wantKeys.size) return out
    for (const it of diaries) {
      const key = String(it.source || '').replace(/^soul(-migrate)?:diary:/, '').replace(/#.*$/, '')
      if (wantKeys.has(key)) out.push(String(it.text || '').slice(0, 400))
      if (out.length >= 3) break
    }
    return out
  }

  return {
    dir, cfg, DOMAINS, TIERS,
    write, writeMood, recall, topicsFromDay,
    list, stats, recentMoods, findMoodNear,
    keyPut, keyGet, readVault, promoteTiers, searchDiaryByRecency,
    extractKeywords, vaultProtect, vaultUnprotect,
    log: audit,
  }
}

export const LAYER_GUIDE = Object.freeze({
  emotional: {
    shallow: '近期对话记忆', surface: '长时间的对话记忆', deep: '较久的对话记忆',
    short: '短期内可完成的约定', long: '长期才能完成的约定', key: '人格、主人信息等高密级(加密)',
  },
  work: {
    shallow: '近期工作记忆', surface: '长时间的工作记忆', deep: '较久的工作记忆',
    short: '短期内可完成的工作', long: '长期才能完成的工作', key: '账号密码、密钥等高密级(加密)',
  },
  mood: '心境层: 记录每次对话当时的心情，按时间戳与记忆关联',
})
