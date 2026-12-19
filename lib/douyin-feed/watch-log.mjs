/**
 * lib/douyin-feed/watch-log.mjs —— 刷到的视频 + 她的感想（2026-12-19）
 *
 * 刷推荐流选出来的片子（标题/作者/链接）按天记进 channels-state/douyin-watch.jsonl，
 * 并在有新增时让她用自己的口吻写一两句感想，一起存下来，供设置页「最近刷了什么」展示。
 *
 * 记录格式（一行一条）：
 *   {"kind":"pick","at":..,"aweme":"..","title":"..","author":"..","url":".."}
 *   {"kind":"thought","at":..,"text":"..","day":"YYYY-MM-DD","count":N}
 * 本文件不用 && / || / ??（本包编码约定）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh')
const DIR = path.join(HOME, 'surfcore', 'channels-state')
const FILE = path.join(DIR, 'douyin-watch.jsonl')

function dayKey(at) {
  const d = new Date(at)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return String(d.getFullYear()) + '-' + m + '-' + day
}

function readAll() {
  try {
    if (!fs.existsSync(FILE)) return []
    const out = []
    for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try { out.push(JSON.parse(line)) } catch (e) { /* 坏行跳过 */ }
    }
    return out
  } catch (e) { return [] }
}

function append(rec) {
  try {
    fs.mkdirSync(DIR, { recursive: true })
    fs.appendFileSync(FILE, JSON.stringify(rec) + '\n', 'utf8')
    return true
  } catch (e) { return false }
}

/** 记下这一批选出来的片子（去重：同一 aweme 只记一次）。 */
export function recordPicks(items, at) {
  const now = Number(at) || Date.now()
  const seen = new Set()
  for (const one of readAll()) {
    if (one && one.kind === 'pick') seen.add(String(one.aweme || ''))
  }
  let added = 0
  for (const it of (Array.isArray(items) ? items : [])) {
    const aweme = String(it.aweme || it.aweme_id || '')
    if (aweme === '') continue
    if (seen.has(aweme)) continue
    seen.add(aweme)
    const ok = append({
      kind: 'pick',
      at: now,
      aweme,
      title: String(it.title || it.desc || '').slice(0, 160),
      author: String(it.author || '').slice(0, 60),
      url: String(it.url || it.share_url || it.web_url || ''),
    })
    if (ok) added += 1
  }
  return added
}

/** 记一句她的感想。 */
export function recordThought(text, at, count) {
  const t = String(text || '').trim()
  if (t === '') return false
  const now = Number(at) || Date.now()
  return append({ kind: 'thought', at: now, text: t.slice(0, 600), day: dayKey(now), count: Number(count) || 0 })
}

/** 最近 N 天的记录（默认 7 天），按时间倒序。 */
export function readRecent(days) {
  const span = Math.max(1, Number(days) || 7)
  const since = Date.now() - span * 24 * 3600 * 1000
  const picks = []
  const thoughts = []
  for (const one of readAll()) {
    if (!one) continue
    const at = Number(one.at) || 0
    if (at < since) continue
    if (one.kind === 'pick') picks.push(one)
    if (one.kind === 'thought') thoughts.push(one)
  }
  picks.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
  thoughts.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
  return { picks, thoughts }
}

/** 今天刷了几条 + 今天最后一条感想时间。 */
export function todayStats(at) {
  const now = Number(at) || Date.now()
  const day = dayKey(now)
  let picks = 0
  let lastThoughtAt = 0
  for (const one of readAll()) {
    if (!one) continue
    if (one.kind === 'pick' && dayKey(Number(one.at) || 0) === day) picks += 1
    if (one.kind === 'thought' && one.day === day) {
      const t = Number(one.at) || 0
      if (t > lastThoughtAt) lastThoughtAt = t
    }
  }
  return { day, picks, lastThoughtAt }
}

export default { recordPicks, recordThought, readRecent, todayStats }
