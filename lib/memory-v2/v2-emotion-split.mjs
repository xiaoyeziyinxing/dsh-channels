import { readFileSync, writeFileSync } from 'node:fs'

/**
 * v2-emotion-split.mjs - 情感浅层「情绪分离」（2026-12-01 补）
 *
 * 只做一件事：把 shallow 里那一坨整段对话原文，拆出「谁有什么情绪、因为什么」的短颗粒，
 * 单独写一条 shallow（source = 'emotion-split'），让检索时情绪不再被长文噪声埋掉。
 *
 * 硬边界（不许越）：
 *   - 不新建 tier、不改 tier 枚举：情绪颗粒仍然写 tier='shallow'
 *   - 不动 v2-mood-auto.mjs / 心境自动抽取那一路
 *   - 不动 recall、不动 surface/deep/short/long 分层与压缩、不动 DPAPI/关键层
 *
 * 实现口径：纯规则 + 关键词 + 启发式。
 *   零外部依赖、零网络、零 await —— 绝不会因为模型服务不可用而卡住 turn/end。
 *   判不出情绪就不写，不硬塞。
 *
 * 对外暴露：
 *   detectTemplate(text)                  纯函数：只判模板不净化（清洗脚本用）
 *   sanitize(text)                        纯函数：模板净化
 *   extractEmotions(text, opts)           纯函数：抽情绪颗粒
 *   createEmotionSplitter({ mem, ... })   带状态（去重）的写入器
 */

/** 情绪颗粒的 source 标识，和 session/event 原文一眼区分开。 */
export const EMOTION_SOURCE = 'emotion-split'

/** 同一 session 内相同颗粒的静默窗口：10 分钟。 */
export const DEFAULT_DEDUP_MS = 10 * 60 * 1000

/** 长度阈值：带提示词标记且超过这个长度，判为整段模板转储。 */
export const TEMPLATE_MIN_LEN = 600
/** 二次兜底：超长 + 人设卡特征串（哪怕没有【】标记）。 */
export const TEMPLATE_LEN2 = 800
/** 一条原文最多产出几个情绪颗粒（防止一段长文炸出一堆）。 */
export const MAX_PER_TURN = 3
/** 单条颗粒硬上限（字）。 */
export const PARTICLE_MAX = 120
/** 超过这个长度不做情绪抽取（贴日志/贴长文不该造情绪）。 */
export const MAX_SCAN_LEN = 4000

// ── 模板判定特征串 ──────────────────────────────────────────────
// 都是桥接/人设注入的段落标记。出现 2 个以上即判模板；
// 出现 1 个且文本超长也判模板（正常聊天不会 600 字里带【人格核心】）。
const TEMPLATE_MARKS = [
  '\u3010\u73b0\u5728\u3011',            // 【现在】
  '\u3010\u5f53\u524d\u65f6\u95f4\u3011',  // 【当前时间】
  '\u3010\u5f53\u524d\u89d2\u8272\u3011',  // 【当前角色】
  '\u3010\u4eba\u683c\u6838\u5fc3\u3011',  // 【人格核心】
  '\u3010\u8eab\u4efd\u5e95\u5ea7\u3011',  // 【身份底座】
  '\u3010\u4f60\u7684\u8eab\u4efd\u3011',  // 【你的身份】
  '\u3010\u6765\u6e90\u5224\u65ad\u3011',  // 【来源判断】
  '\u3010\u53ea\u7528\u4e8e\u81ea\u5df1\u3011', // 【只用于自己】
  '\u3010\u672c\u6b21\u6d88\u606f\u5feb\u7167\u3011', // 【本次消息快照】
  '\u3010\u5524\u9192\u3011',              // 【唤醒】
  '\u3010\u4e3b\u52a8\u627e\u4e3b\u4eba',  // 【主动找主人…
  '\u3010\u4f1a\u8bdd\u4ee4\u724c\u3011',  // 【会话令牌】
  '\u3010B\u7ad9\u8bb0\u5fc6\u68c0\u7d22', // 【B站记忆检索
  '\u3010\u8bb0\u5fc6\u5361',              // 【记忆卡 …
  '\u3010\u672c\u4f1a\u8bdd\u8fd1\u671f\u5bf9\u8bdd\u3011', // 【本会话近期对话】
  '\u3010\u7075\u67a2\u6700\u8fd1\u8bb0\u5fc6\u3011',   // 【灵枢最近记忆】
  '\u3010\u8bb0\u5fc6\u4e0e\u6700\u8fd1\u3011',          // 【记忆与最近】
]

// 人设卡特征串（没有【】标记时的兜底）
const RE_PERSONA_BLOCK = /\u4f60\u662f(\u4e00\u4e2a|\u4e00\u540d)|\u4f60\u7684\u4eba\u8bbe|\u4ee5\u4e0b\u662f\u4f60\u7684\u4eba\u683c|\u4f60\u7684\u4eba\u683c\u8bbe\u5b9a/

const MARK_SNAP = '\u3010\u672c\u6b21\u6d88\u606f\u5feb\u7167\u3011'
const MARK_WAKE = '\n\u3010\u5524\u9192\u3011'

function marksOf(t) {
  const hit = []
  for (const m of TEMPLATE_MARKS) if (t.includes(m)) hit.push(m)
  return hit
}

/**
 * 纯函数：只判是不是模板转储，不做任何改写。
 * 返回 { template, reason, marks }
 */
export function detectTemplate(raw) {
  try {
    const t = String(raw == null ? '' : raw).trim()
    if (!t) return { template: false, reason: '', marks: [] }
    const marks = marksOf(t)
    if (marks.length >= 2) {
      return { template: true, reason: '\u591a\u6bb5\u63d0\u793a\u8bcd/\u4eba\u8bbe\u6807\u8bb0(' + marks.length + '\u4e2a:' + marks.join('') + ')\uff0c\u957f\u5ea6' + t.length, marks }
    }
    if (marks.length >= 1 && t.length >= TEMPLATE_MIN_LEN) {
      return { template: true, reason: '\u63d0\u793a\u8bcd\u6807\u8bb0(' + marks[0] + ')+\u8d85\u957f' + t.length + '\u5b57', marks }
    }
    if (t.length >= TEMPLATE_LEN2 && RE_PERSONA_BLOCK.test(t)) {
      return { template: true, reason: '\u4eba\u8bbe\u5361\u7279\u5f81\u4e32+\u8d85\u957f' + t.length + '\u5b57', marks }
    }
    return { template: false, reason: '', marks }
  } catch {
    return { template: false, reason: '', marks: [] }
  }
}

/** 从【本次消息快照】的 JSON 里捞出真实对话（模板转储里唯一有价值的残渣）。 */
function salvageSnapshot(t) {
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
    const out = []
    for (const m of arr) {
      const x = String(m && m.text ? m.text : '').trim()
      if (x) out.push(x)
    }
    return out.join('\n')
  } catch {
    return ''
  }
}

/**
 * 纯函数：模板净化。
 * 返回 { text, dropped, reason, salvaged }
 *   - 正常对话 → { text: 原文, dropped:false, reason:'' }
 *   - 整段模板 → { text:'', dropped:true, reason }
 *   - 模板里带快照 → { text: 捞出来的真话, dropped:false, salvaged:true }
 */
export function sanitize(raw) {
  try {
    const t = String(raw == null ? '' : raw).trim()
    if (!t) return { text: '', dropped: true, reason: '\u7a7a\u6587\u672c', salvaged: false }
    const d = detectTemplate(t)
    if (!d.template) return { text: t, dropped: false, reason: '', salvaged: false }
    const s = salvageSnapshot(t)
    if (s && s.trim().length >= 3) {
      return { text: s.trim().slice(0, 2000), dropped: false, reason: '\u6a21\u677f\u5df2\u6377\u53d6\u771f\u5b9e\u7247\u6bb5\uff1a' + d.reason, salvaged: true }
    }
    return { text: '', dropped: true, reason: d.reason, salvaged: false }
  } catch {
    return { text: '', dropped: true, reason: '\u51c0\u5316\u5f02\u5e38', salvaged: false }
  }
}

// ── 情绪词库 ────────────────────────────────────────────────────
// 只收多字词（单字「累/烦/气」会被 累积/麻烦/天气 误伤）。
// base 是基础强度；命中强度修饰再乘系数。
const GROUPS = [
  { mood: '\u51b3\u7edd', base: 0.85, src: '\u4e0d\u540e\u6094|\u65e0\u6094|\u60c5\u51fa\u81ea\u613f|\u4e8b\u8fc7\u65e0\u6094|\u653e\u4e0b\u4e86|\u770b\u5f00\u4e86|\u60f3\u901a\u4e86|\u6b7b\u5fc3\u4e86|(?<![\u786e\u627f\u516c\u5426\u9ed8])\u8ba4\u4e86' },
  { mood: '\u65e0\u5948', base: 0.45, src: '\u7b97\u4e86|\u968f\u4fbf\u5427|\u65e0\u6240\u8c13|\u7231\u548b\u548b|\u62c9\u5012|\u767d\u5fd9|\u8fd8\u662f\u6ca1|\u8fd8\u662f\u4e0d\u884c|\u4e00\u76f4\u6ca1|\u6ca1\u53d8\u5316|\u6ca1\u52a8' },
  { mood: '\u91ca\u7136', base: 0.60, src: '\u770b\u5f00\u4e86|\u60f3\u5f00\u4e86|\u91ca\u7136|\u5766\u7136|\u8ba4\u547d' },
  { mood: '\u6ee1\u8db3', base: 0.55, src: '\u641e\u5b9a\u4e86|\u641e\u5b9a|\u8dd1\u901a\u4e86|\u4fee\u597d\u4e86|\u5f04\u597d\u4e86|\u6539\u597d\u4e86|\u5199\u597d\u4e86|\u53ef\u4ee5\u4e86|\u6ca1\u95ee\u9898\u4e86|\u7a33\u4e86|\u6210\u529f\u4e86' },
  { mood: '\u597d\u5947', base: 0.40, src: '\u597d\u5947|\u60f3\u77e5\u9053|\u60f3\u770b\u770b' },
  { mood: '\u5e73\u6de1', base: 0.30, src: '\u8fd8\u884c|\u8fd8\u597d|\u51d1\u5408|\u4e00\u822c\u822c' },
  { mood: '\u60e6\u8bb0', base: 0.45, src: '\u653e\u4e0d\u4e0b|\u53fb\u8bb0|\u4e00\u76f4\u60f3\u7740|\u603b\u60f3\u7740|\u8fd8\u60f3\u7740|\u60f3\u4f60|\u60f3\u4ed6|\u5ff5\u7740' },
  { mood: '\u522b\u626d', base: 0.40, src: '\u522b\u626d|\u602a\u602a\u7684|\u4e0d\u592a\u5bf9\u52b2|\u4e0d\u592a\u5bf9' },
  { mood: '\u4f4e\u843d', base: 0.60, src: '\u63d0\u4e0d\u8d77\u52b2|\u6ca1\u52b2|\u6ca1\u610f\u601d|\u4e27\u6c14|\u5fc3\u91cc\u7a7a|\u7a7a\u843d\u843d|\u6ca1\u611f\u89c9\u4e86|\u597d\u4e27' },
  { mood: '\u60ca\u8bb6', base: 0.60, src: '\u5c45\u7136|\u7adf\u7136|\u6ca1\u60f3\u5230|\u60f3\u4e0d\u5230' },
  { mood: '\u75b2\u60eb', base: 0.60, src: '\u7d2f\u6b7b\u4e86|\u7d2f\u6b7b|\u7d2f\u762b|\u7d2f\u574f|\u597d\u7d2f|\u592a\u7d2f|\u5f88\u7d2f|\u6709\u70b9\u7d2f|\u7d2f\u4e86|\u75b2\u60eb|\u71ac\u591c|\u503c\u73ed|\u5fd9\u6b7b\u4e86|\u5fd9\u4e00\u5929|\u5fd9\u5230|\u56f0\u6b7b|\u597d\u56f0|\u6ca1\u7761|\u901a\u5bb5' },
  { mood: '\u751f\u6c14', base: 0.70, src: '\u751f\u6c14|\u6c14\u6b7b|\u6c14\u4eba|\u706b\u5927|\u607c\u706b|\u70e6\u6b7b|\u597d\u70e6|\u592a\u70e6|\u5f88\u70e6|\u70e6\u8e81|\u5fc3\u70e6|\u70e6\u4eba|\u7a9d\u706b' },
  { mood: '\u96be\u8fc7', base: 0.70, src: '\u96be\u8fc7|\u4f24\u5fc3|\u60f3\u54ed|\u54ed\u4e86|\u773c\u6cea|\u5fc3\u9178|\u5931\u843d|\u4f4e\u843d|\u6cae\u4e27|\u4e0d\u597d\u53d7' },
  { mood: '\u59d4\u5c48', base: 0.60, src: '\u59d4\u5c48|\u51a4\u6789|\u51ed\u4ec0\u4e48|\u6b3a\u8d1f' },
  { mood: '\u7126\u8651', base: 0.65, src: '\u7126\u8651|\u7d27\u5f20|\u5fc3\u614c|\u597d\u614c|\u614c\u4e86|\u614c\u5f20|\u5bb3\u6015|\u62c5\u5fc3|\u4e0d\u5b89|\u53d1\u6101' },
  { mood: '\u5f00\u5fc3', base: 0.65, src: '\u5f00\u5fc3|\u9ad8\u5174|\u592a\u597d\u4e86|\u597d\u8036|\u723d\u6b7b|\u597d\u723d|\u7b11\u6b7b|\u7f8e\u6ecb\u6ecb|\u4e50\u6b7b|\u5e78\u798f|\u8212\u670d' },
  { mood: '\u6e29\u6696', base: 0.55, src: '\u6e29\u6696|\u6696\u5fc3|\u7a9d\u5fc3|\u5b89\u5fc3|\u8e0f\u5b9e|\u611f\u52a8' },
  { mood: '\u5fc3\u75bc', base: 0.65, src: '\u5fc3\u75bc|\u63ea\u5fc3|\u820d\u4e0d\u5f97' },
  { mood: '\u5b64\u72ec', base: 0.60, src: '\u5b64\u72ec|\u5b64\u5355|\u6ca1\u4eba\u966a|\u4e00\u4e2a\u4eba\u5f85' },
  { mood: '\u611f\u6fc0', base: 0.40, src: '\u8c22\u8c22|\u611f\u8c22|\u591a\u8c22|\u8c22\u5566|\u8f9b\u82e6\u4e86|\u9ebb\u70e6\u4f60\u4e86' },
  { mood: '\u671f\u5f85', base: 0.50, src: '\u671f\u5f85|\u7b49\u4e0d\u53ca|\u76fc\u7740|\u5feb\u70b9\u5230' },
]

const STRONG = /\u6b7b\u4e86|\u6b7b\u6211|\u8981\u6b7b|\u592a[\u7d2f\u70e6\u6c14\u96be\u5d29\u56f0]|\u8d85\u7ea7|\u7279\u522b|\u975e\u5e38|\u6781\u5ea6|\u5b8c\u5168|\u7b80\u76f4|\u771f\u7684[\u7d2f\u70e6\u6c14\u96be\u5d29]|\u65e0\u6094|\u4e0d\u540e\u6094|\u60c5\u51fa\u81ea\u613f/
const WEAK = /\u6709\u70b9|\u4e00\u70b9|\u7a0d\u5fae|\u4e9b\u8bb8|\u7565\u5e26/
const NEG_PRE = /(?:\u6ca1\u4ec0\u4e48|\u6ca1\u6709|\u4e0d\u600e\u4e48|\u5e76\u4e0d|\u4e0d\u592a|\u4e0d\u60f3|\u4e0d|\u6ca1|\u522b|\u672a|\u54ea)[^\uff0c\u3002\uff01\uff1f\uff1b;\s]{0,2}$/
const SECRET = /\u5bc6\u7801|\u53e3\u4ee4|token|api[_-]?key|secret|\u79c1\u94a5|\u5bc6\u94a5|password|bearer/i

// 技术语境：命中这些词的分句不产情绪颗粒（技术讨论不该出情绪）
const TECH = /\.mjs|\.js|\.json|\.jsonl|\u7b2c\s*\d+\s*\u884c|\u51fd\u6570|\u811a\u672c|node\b|\u62a5\u9519|\u5806\u6808|\u914d\u7f6e|\u63d2\u4ef6|\u63a5\u53e3|API|\u8def\u5f84|C:\\\\|bug|\u91cd\u542f|\u90e8\u7f72|\u7f16\u8bd1|\u6253\u5370|\u65e5\u5fd7|\u53d8\u91cf|\u53c2\u6570|\u6570\u636e\u5e93|\u5206\u652f|commit|\u63d0\u4ea4\u4ee3\u7801|\u8bed\u6cd5|\u6570\u7ec4|\u5b57\u6bb5|\u89e3\u6790|\u6ce8\u518c|\u6a21\u5757|\u56de\u8c03|hook|ctx\.|mem\./i
// 但技术句里带着明确的个人感受时仍要留下（「这个 bug 烦死了」）
const PERSONAL_FEEL = /\u6211[^\uff0c\u3002\uff01\uff1f\s]{0,8}(\u7d2f|\u70e6|\u6c14|\u96be\u8fc7|\u5f00\u5fc3|\u5d29\u6e83|\u7126\u8651|\u5bb3\u6015)|\u597d(\u7d2f|\u70e6|\u6c14|\u96be\u8fc7)|\u592a(\u7d2f|\u70e6|\u6c14)|\u6b7b\u4e86|\u53d7\u4e0d\u4e86|\u9876\u4e0d\u4f4f|\u5fc3(\u91cc|\u60c5)[^\u3002]{0,6}(\u96be\u53d7|\u5835|\u9178)/

// 技术/指令文本闸（2026-12-10 补）：干活会话的「规则/方案/派发/代码」正文里，
// 「搞定」「修好了」「方案」会被 满足/焦虑 词库误命中。整段命中 2 个以上
// 技术/指令特征且无明确个人感受时判为工作文本，不抽成情绪。复用 detectTemplate 与 PERSONAL_FEEL。
const TECH_INSTRUCTION = /禁止|必须|不要|规则|方案|派发|指令|命令|结论一句话|一句话说清|空壳兜底|核查完成|禁止只写|不要反问|字段|参数|变量|函数|脚本|插件|接口|配置|\.mjs|\.js\b|\.json\b|node\b|commit|disprove|JSON|冒烟|session-[0-9a-f]{8}|[A-Za-z]:\\/
function looksLikeTechInstruction(text) {
  const t = String(text == null ? '' : text).trim()
  if (!t) return false
  if (detectTemplate(t).template) return true
  const re = new RegExp(TECH_INSTRUCTION.source, 'g')
  let hits = 0
  let m
  while ((m = re.exec(t)) !== null) {
    hits++
    if (hits >= 2) break
  }
  if (hits < 2) return false
  if (PERSONAL_FEEL.test(t)) return false
  return true
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)) }
function round2(n) { return Math.round(n * 100) / 100 }

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : t.slice(0, n) + '\u2026'
}

function findHits(text, src) {
  const re = new RegExp(src, 'g')
  const out = []
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[0] === '') { re.lastIndex++; continue }
    const i = m.index
    const pre = text.slice(Math.max(0, i - 6), i)
    if (NEG_PRE.test(pre)) continue
    out.push({ i, w: m[0] })
  }
  return out
}

/** 按句子切（。！？!?；;\n），保留句子内容当「因为什么」。 */
function splitSentences(t) {
  return String(t || '')
    .split(/[\u3002\uff01\uff1f!?\uff1b;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
}

/**
 * 纯函数：一段（已净化的）文本 → 情绪颗粒数组。
 * 每项 { text, mood, intensity, reason, hit, subject }
 * 判不出就返回 []，不抛错。
 */
export function extractEmotions(raw, opts = {}) {
  try {
    if (typeof raw !== 'string') return []
    const text = raw.trim()
    if (text.length < 2) return []
    if (text.length > MAX_SCAN_LEN) return []
    if (SECRET.test(text)) return []
    if (looksLikeTechInstruction(text)) return []
    const subject = String(opts.subject || '\u5c0f\u53f6\u5b50')

    const out = []
    for (const sent of splitSentences(text)) {
      if (sent.length < 2) continue
      // 技术语境过滤
      if (TECH.test(sent) && !PERSONAL_FEEL.test(sent)) continue

      let best = null
      for (const g of GROUPS) {
        const hits = findHits(sent, g.src)
        if (!hits.length) continue
        let mul = 1
        if (STRONG.test(sent)) mul *= 1.25
        if (WEAK.test(sent)) mul *= 0.70
        const score = round2(g.base * mul)
        if (!best || score > best.score) best = { mood: g.mood, score, hit: hits[0].w, i: hits[0].i }
      }
      if (!best) continue

      const reason = clip(sent, 70)
      const line = subject + '\u611f\u5230' + best.mood + '\uff08' + reason + '\uff09'
      out.push({
        text: clip(line, PARTICLE_MAX),
        mood: best.mood,
        intensity: clamp(round2(best.score), 0.15, 0.95),
        reason,
        hit: best.hit,
        subject,
      })
    }
    // 强度高的优先，最多 MAX_PER_TURN 条
    out.sort((a, b) => b.intensity - a.intensity)
    return out.slice(0, MAX_PER_TURN)
  } catch {
    return []
  }
}

function normKey(s) {
  return String(s || '').replace(/[\s\u3000\uff0c\u3002\uff01\uff1f\uff1b;\u3001\u2026"'`]/g, '').toLowerCase()
}

/**
 * 带状态的写入器：负责净化 → 抽颗粒 → 去重 → 落盘。
 * 所有失败都吞掉并返回原因，绝不抛给 turn/end。
 */
export function createEmotionSplitter(o = {}) {
  const mem = o.mem
  const log = typeof o.logger === 'function' ? o.logger : () => {}
  const dedupMs = Number.isFinite(o.dedupMs) ? o.dedupMs : DEFAULT_DEDUP_MS
  const source = o.source || EMOTION_SOURCE
  const now = typeof o.now === 'function' ? o.now : () => Date.now()

  const lastAt = new Map()
  let seeded = false

  // 落盘窗口文件：多个插件实例各自持有一份内存 lastAt，flush 相差 2ms 时
  // 内存去重挡不住，靠这个文件把「同会话同颗粒」的写入窗口跨实例共享。
  let syncPath = ''
  if (typeof o.syncFile === 'string') syncPath = o.syncFile
  function readSync() {
    if (!syncPath) return null
    try {
      return JSON.parse(readFileSync(syncPath, 'utf8'))
    } catch (e) {
      return null
    }
  }
  function writeSync(k, at) {
    if (!syncPath) return
    try {
      let obj = readSync()
      if (!obj) obj = {}
      obj[k] = at
      const cut = at - dedupMs
      for (const key of Object.keys(obj)) {
        if (Number(obj[key]) < cut) delete obj[key]
      }
      writeFileSync(syncPath, JSON.stringify(obj), 'utf8')
    } catch (e) {
      log('[emotion-split] 落盘去重写入失败（忽略）: ' + (e ? e.message : ''))
    }
  }

  // 首次调用时从已有 shallow 里回填去重水位，DSH 重启不会把 10 分钟窗口重置掉。
  function seed() {
    if (seeded) return
    seeded = true
    try {
      const disk = readSync()
      if (disk) {
        for (const key of Object.keys(disk)) {
          const at = Number(disk[key])
          const prevSeed = lastAt.has(key) ? lastAt.get(key) : 0
          if (Number.isFinite(at)) {
            if (at > prevSeed) lastAt.set(key, at)
          }
        }
      }
    } catch (e) {
      log('[emotion-split] 落盘去重读取失败（忽略）: ' + (e ? e.message : ''))
    }
    try {
      const rows = []
      if (typeof mem?.list === 'function') {
        for (const dom of ['emotional', 'work']) {
          try { rows.push(...(mem.list(dom, 'shallow', 400) || [])) } catch {}
        }
      }
      for (const it of rows) {
        if (!it || String(it.source || '') !== source) continue
        const sid = String(it.sessionId || '')
        const k = sid + '|' + normKey(it.text)
        const at = Number(it.createdAt) || 0
        const prev = lastAt.get(k) || 0
        if (at > prev) lastAt.set(k, at)
      }
      if (lastAt.size) log('[emotion-split] 回填去重水位 ' + lastAt.size + ' 条')
    } catch (e) {
      log('[emotion-split] 回填失败（忽略）: ' + (e && e.message))
    }
  }

  /**
   * 判一轮。
   * 入参 { sessionId, domain, texts:[原文...], createdAt, subject }
   * 返回 { particles:[{text,mood,intensity,written,reason}], dropped:[{reason,len}], written:[id] }
   */
  function consider(a = {}) {
    const res = { particles: [], dropped: [], written: [] }
    try {
      seed()
      const t = Number.isFinite(a.createdAt) ? a.createdAt : now()
      const sid = String(a.sessionId || '')
      const domain = String(a.domain || 'emotional')
      // 干活会话不抽情绪：work 域一律跳过（指令/技术方案里「搞定/方案」会误命中情绪词库）。
      // 情绪只从真实聊天（emotional 域）抽。
      if (domain === 'work') {
        log('[emotion-split] work 域跳过 ' + sid.slice(0, 12))
        return res
      }
      const texts = Array.isArray(a.texts) ? a.texts : (typeof a.text === 'string' ? [a.text] : [])

      const pool = []
      for (const raw of texts) {
        const san = sanitize(raw)
        if (san.dropped) {
          res.dropped.push({ reason: san.reason, len: String(raw == null ? '' : raw).length })
          continue
        }
        pool.push(...extractEmotions(san.text, { subject: a.subject }))
      }

      // 同一轮内先去重
      const seen = new Set()
      const uniq = []
      for (const p of pool) {
        const k = normKey(p.text)
        if (seen.has(k)) continue
        seen.add(k)
        uniq.push(p)
      }

      for (const p of uniq.slice(0, MAX_PER_TURN)) {
        const key = sid + '|' + normKey(p.text)
        // 每个实例内存 lastAt 可能同时 seed（都为空），写前再读一次落盘窗口，
        // 挡住 2ms 间隔的第二次 flush 重复落库。
        let prev = lastAt.has(key) ? lastAt.get(key) : 0
        const diskNow = readSync()
        if (diskNow) {
          const dp = Number(diskNow[key]) ? Number(diskNow[key]) : 0
          if (dp > prev) prev = dp
        }
        if (prev > 0) {
          if (t - prev < dedupMs) {
            res.particles.push({ ...p, written: false, reason: 'dedup' })
            continue
          }
        }
        if (typeof mem?.write !== 'function') {
          res.particles.push({ ...p, written: false, reason: 'no-write' })
          continue
        }
        const r = mem.write({
          domain,
          tier: 'shallow',
          text: p.text,
          keywords: [p.mood, p.hit].filter(Boolean),
          createdAt: t,
          sessionId: sid,
          source,
          importance: p.intensity,
        })
        if (!r || r.ok === false) {
          res.particles.push({ ...p, written: false, reason: 'write-failed' })
          continue
        }
        lastAt.set(key, t)
        writeSync(key, t)
        res.written.push(r.id)
        res.particles.push({ ...p, written: true, reason: 'ok', id: r.id })
        log('[emotion-split] ' + p.mood + ' ' + p.intensity + ' [' + (r.id || '') + '] ' + p.text)
      }
      return res
    } catch (e) {
      log('[emotion-split] 抽取异常（已忽略）: ' + (e && e.message))
      return res
    }
  }

  return { consider, sanitize, extractEmotions, detectTemplate, stats: () => ({ dedupKeys: lastAt.size, dedupMs }) }
}
