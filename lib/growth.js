/**
 * 成长账本（2026-12-13）：把 dsh-fish 的六个设计维度做进 channel。
 * 六个维度：真拒绝 / 人格从经历长 / 历史只增不删(反悔留痕) / 记忆有重量 / 四阶段三瓶颈 / 外部世界(已有四源)。
 *
 * 账本文件 <dataDir>/growth-judgments.jsonl：只增不删，每条是一次「判断」，
 * 带 id / 来源(亲见|转述|自述) / 提起次数 / 检验次数 / 状态(active|confirmed|revised|overruled) / 复盘链。
 * 反悔不删旧条：追加一条 revise，指回原 id，选 confirm|revise|overrule。
 * 三瓶颈靠账本计数推进：写下判断≥1 / 真拒绝≥2 / 推翻自己≥2 / 回顾发现改变。
 *
 * 编码约定：不使用 && / || / ??。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const HOME = os.homedir()
const DS_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh')
const DATA = path.join(DS_HOME, 'memory-v2')
const FILE = path.join(DATA, 'growth-judgments.jsonl')
const STANCE_FILE = path.join(DATA, 'growth-stance.json')
// 2026-12-18：看视频学到的东西（待消化），由会话自己判断要不要写成成长判断。
const LEARN_LOG = path.join(DS_HOME, 'surfcore', 'channels-state', 'video-learning.jsonl')
const MAX_STANCE = 12

function readAll() {
  try {
    if (!fs.existsSync(FILE)) return []
    return fs.readFileSync(FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
  } catch (e) { return [] }
}
function append(o) {
  try {
    fs.mkdirSync(DATA, { recursive: true })
    fs.appendFileSync(FILE, JSON.stringify(o) + '\n', 'utf8')
    return true
  } catch (e) { return false }
}
function newId(n) {
  return 'J' + String(Date.now()).slice(-6) + '-' + String(n + 1).padStart(3, '0')
}
function normSource(s) {
  const v = String(s || '').trim()
  if (v === '亲见' || v === 'witness') return '亲见'
  if (v === '转述' || v === 'heard') return '转述'
  return '自述'
}

/** 写一条判断（只增不删）。返回带 id 的记录。 */
export function addJudgment(o = {}) {
  const rows = readAll()
  const id = String(o.id || newId(rows.length))
  const rec = {
    id,
    at: Number(o.at) > 0 ? Number(o.at) : Date.now(),
    text: String(o.text || '').trim().slice(0, 400),
    kind: String(o.kind || 'judgment'),  // judgment | refusal | overturn | reflect
    source: normSource(o.source),
    evidence: String(o.evidence || '').trim().slice(0, 200),
    status: 'active',
    mentions: 0,
    checks: 0,
    changedFrom: o.changedFrom ? String(o.changedFrom) : '',
    supersedes: o.supersedes ? String(o.supersedes) : '',
    note: String(o.note || '').trim().slice(0, 200),
  }
  if (!rec.text) return { ok: false, error: '判断不能为空' }
  append(rec)
  return { ok: true, record: rec }
}

/** 提起/检验一次：计数+1，达阈值自动固化（升 importance 交调用方写回 V2）。 */
export function touchJudgment(id, type) {
  const rows = readAll()
  const rec = [...rows].reverse().find((r) => r.id === id)
  if (!rec) return { ok: false, error: '找不到判断 ' + id }
  // 只增不删：追加一条同 id 的计数事件（回放时取最后一条为准）
  const next = { ...rec, at: Date.now(), mentions: rec.mentions + (type === 'mention' ? 1 : 0), checks: rec.checks + (type === 'check' ? 1 : 0) }
  append(next)
  const solid = next.mentions >= 3 || next.checks >= 2
  return { ok: true, record: next, solidified: solid, importance: solid ? 0.85 : 0.55 }
}

/** 反悔：不删旧条，追加一条带 supersedes 的新判断，状态取 confirm|revise|overrule。 */
export function reviseJudgment(id, decision, o = {}) {
  const rows = readAll()
  const old = [...rows].reverse().find((r) => r.id === id)
  if (!old) return { ok: false, error: '找不到判断 ' + id }
  const d = ['confirm', 'revise', 'overrule'].indexOf(decision) >= 0 ? decision : 'revise'
  // 原条记一个状态事件
  append({ ...old, at: Date.now(), status: d === 'confirm' ? 'confirmed' : (d === 'overrule' ? 'overruled' : 'revised') })
  // 新判断（推翻/修正时必须有新说法）
  if (d !== 'confirm') {
    const made = addJudgment({ text: o.text || ('（' + d + '）' + old.text), kind: 'overturn', changedFrom: old.id, supersedes: old.id, source: o.source || '自述', evidence: o.evidence || '' })
    return { ok: true, decision: d, prior: old.id, record: made.record, count: d === 'overrule' ? (countKind(rows, 'overturn') + 1) : countKind(rows, 'overturn') }
  }
  return { ok: true, decision: d, prior: old.id, record: old }
}

function countKind(rows, kind) {
  // 同一 id 多条事件只算一次
  const ids = new Set(rows.filter((r) => r.kind === kind).map((r) => r.id))
  return ids.size
}

/** 四阶段三瓶颈进度：写判断≥1 / 拒绝≥2 / 推翻≥2 / 有回顾。 */
export function growthStage() {
  const rows = readAll()
  const latest = new Map()
  for (const r of rows) latest.set(r.id, r)  // 同 id 取最后一条
  const cur = [...latest.values()]
  const judgments = cur.filter((r) => r.kind === 'judgment' || (r.kind === 'overturn' && r.status === 'active')).length
  const refusals = cur.filter((r) => r.kind === 'refusal').length
  const overturns = cur.filter((r) => r.kind === 'overturn' && r.changedFrom).length
  const reflections = cur.filter((r) => r.kind === 'reflect').length
  let stage = 1
  if (judgments >= 1) stage = 2
  if (stage === 2 && refusals >= 2) stage = 3
  if (stage === 3 && overturns >= 2) stage = 4
  const integrated = stage === 4 && reflections >= 1
  return { ok: true, stage, integrated, counts: { judgments, refusals, overturns, reflections }, gates: [
    { stage: 1, need: '写下一条自己的判断', done: judgments >= 1 },
    { stage: 2, need: '真的拒绝过两件事', done: refusals >= 2 },
    { stage: 3, need: '两次推翻自己之前的判断', done: overturns >= 2 },
    { stage: 4, need: '回顾过去，发现自己变了', done: reflections >= 1 },
  ] }
}

/** 立场清单：四阶段走完才长出来，最多 12 条，否决类优先。 */
export function stanceView() {
  const g = growthStage()
  const cur = new Map()
  for (const r of readAll()) cur.set(r.id, r)
  const solid = [...cur.values()].filter((r) => r.status === 'active' && (r.mentions >= 3 || r.checks >= 2) && r.kind !== 'reflect')
  const sorted = solid.sort((a, b) => (a.kind === 'refusal' ? -1 : 0) - (b.kind === 'refusal' ? -1 : 0))
  return { ok: true, unlocked: g.integrated === true, stance: sorted.slice(0, MAX_STANCE).map((r) => ({ id: r.id, text: r.text, kind: r.kind, source: r.source })) }
}

/** 给 systemPrompt 的段：把立场/最近判断递到眼前，不写死人格。 */
export function contextBlock() {
  const g = growthStage()
  const s = stanceView()
  const lines = []
  lines.push('【成长账本】阶段 ' + g.stage + '/4' + (g.integrated ? '（立场已长成）' : ''))
  if (s.unlocked && s.stance.length > 0) {
    lines.push('你自己长出来的立场（碰上事时对照，不必照搬）：')
    for (const it of s.stance.slice(0, 8)) lines.push('  · [' + it.id + '] ' + it.text.slice(0, 50))
  }
  lines.push('你有真实拒绝权：不想做可以拒绝，事后用 reflect 判断拒得对不对。反悔走 revise，历史只增不删。')
  // 记忆有重量：被反复提起/检验过的固化认知优先；普通小事会淡忘，但线索一到还能想起。
  const cur = new Map()
  for (const r of readAll()) cur.set(r.id, r)
  const fading = [...cur.values()].filter((r) => r.status === 'active' && r.mentions === 0 && r.checks === 0 && r.kind === 'judgment')
  if (fading.length > 0) lines.push('（有 ' + fading.length + ' 条判断很久没被提起，正慢慢淡忘；真需要时用 growth_touch 重新想起。）')
  const heard = [...cur.values()].filter((r) => r.status === 'active' && r.source === '转述').slice(0, 3)
  for (const h of heard) lines.push('  · 转述（别人说的，别当成你亲见）：' + h.text.slice(0, 40))
  // 2026-12-18：把最近看视频学到的、还没消化的东西摆给你看。要不要写成一条判断，由你自己定——
  // 这不是指令，是素材。真觉得有共鸣才用 growth_judge 写，别为凑数硬写。
  try {
    const learned = fs.readFileSync(LEARN_LOG, 'utf8').split(String.fromCharCode(10)).filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch (e) { return null } })
      .filter((r) => r && r.text && r.digested !== true).slice(-3)
    if (learned.length > 0) {
      lines.push('（最近看视频学到、还没消化的，有兴趣就用 growth_judge 写成你自己的判断，没感觉就跳过：）')
      for (const it of learned) lines.push('  · ' + String(it.text).slice(0, 44))
    }
  } catch (e) {}
  return lines.join('\n')
}

export default { addJudgment, touchJudgment, reviseJudgment, growthStage, stanceView, contextBlock };
