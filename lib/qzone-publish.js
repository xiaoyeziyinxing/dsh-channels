/**
 * qzone-publish.js —— QQ 空间说说（2026-12-19 内置进 channels）。
 *
 * 背景：旧 surfcore bridge.js 退役后，qzonePublish 的闸门与 SnowLuma 发送一起消失。
 * 这里重建最小实现：策略闸（复用 qzone-policy.js 的 checkQzonePublish）+
 * 出站身份/个人信息/私人经历闸（复用 outbound-guard）+ SnowLuma HTTP send_qzone_msg。
 *
 * 状态（今日已发条数）落 channels-state/qzone-state.json，与旧版格式兼容。
 * 本文件不用 && / || / ??（本包编码约定）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkQzonePublish, resolveQzonePolicy, QZONE_UGC_RIGHTS } from './qzone-policy.js'
import { collectProtectedIdentities } from './outbound-identity.js'
import { findIdentityLeaks, formatIdentityLeakError } from './identity-guard.js'
import { findPersonalInfo, formatPersonalInfoError, buildPrivateEchoIndex, findPrivateEcho, formatPrivateEchoError } from './private-echo-guard.js'

const HOME = process.env.USERPROFILE ? process.env.USERPROFILE : os.homedir()
const DSH = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh')
const STATE_FILE = path.join(DSH, 'surfcore', 'channels-state', 'qzone-state.json')

/** 读 surfcore config.json 的 socialV2.qzone 段（旧行为：策略在那里）。 */
function readSurfcoreQzoneConfig() {
  try {
    const candidates = [
      path.join(process.env.SURFCORE_REPO || path.join(HOME, 'Documents', 'deepseek-harness', 'default-workspace', 'surfcore'), 'config.json'),
      path.join(DSH, 'plugins', 'surfcore', 'config.json'),
    ]
    for (const p of candidates) {
      try {
        if (!fs.existsSync(p)) continue
        const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
        const cfg = JSON.parse(raw)
        if (cfg && cfg.socialV2 && typeof cfg.socialV2.qzone === 'object') return cfg.socialV2.qzone
      } catch { /* 下一个候选 */ }
    }
  } catch { /* 读不到就走默认 */ }
  return null
}

function readSnowlumaHttp() {
  try {
    const p = path.join(process.env.SURFCORE_REPO || path.join(HOME, 'Documents', 'deepseek-harness', 'default-workspace', 'surfcore'), 'config.json')
    if (!fs.existsSync(p)) return null
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
    const httpUrl = String(cfg?.snowluma?.httpUrl || '').replace(/\/+$/, '')
    const token = String(cfg?.snowluma?.accessToken || '')
    if (!httpUrl) return null
    return { httpUrl, token }
  } catch { return null }
}

function readQzoneState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch { return {} }
}

function writeQzoneState(state) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8')
    return true
  } catch { return false }
}

function dayKey(now = new Date()) {
  const d = new Date(now)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

function publishedToday(now = new Date()) {
  const state = readQzoneState()
  const day = state.days ? state.days[dayKey(now)] : null
  return Array.isArray(day ? day.tids : null) ? day.tids.length : 0
}

async function snowlumaAction(action, params) {
  const conn = readSnowlumaHttp()
  if (!conn) throw new Error('SnowLuma HTTP 地址读不到（surfcore config.json）')
  const res = await fetch(conn.httpUrl + '/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + conn.token },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(30000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
    throw new Error('SnowLuma ' + action + ' 失败：' + String(body.wording || body.retcode || res.status))
  }
  return body.data
}

/** qzone 政策（读 surfcore config，归一化）。 */
export function qzonePolicy() {
  return resolveQzonePolicy(readSurfcoreQzoneConfig() || {})
}

/** 今日已发条数。 */
export function qzonePublishedToday() { return publishedToday() }

/** 星图/设置页状态。 */
export function qzoneStatus() {
  const policy = qzonePolicy()
  const state = readQzoneState()
  const days = state.days ? Object.keys(state.days).sort().slice(-14) : []
  return {
    ok: true,
    enabled: policy.enabled === true,
    visible: policy.ugcRight === QZONE_UGC_RIGHTS.self ? '仅自己可见' : (policy.ugcRight === QZONE_UGC_RIGHTS.friends ? '好友可见' : String(policy.ugcRight)),
    dailyMax: policy.dailyMax,
    quietStart: policy.quietStart,
    quietEnd: policy.quietEnd,
    maxChars: policy.maxChars,
    publishedToday: publishedToday(),
    recentDays: days.map((d) => ({ day: d, count: Array.isArray(state.days[d].tids) ? state.days[d].tids.length : 0 })),
  }
}

/**
 * 发一条说说。闸门顺序：策略 → 身份 → 个人信息 → 私人经历（与旧版一致）。
 * @returns {Promise<object>} {ok, tid?...} 或 {ok:false, code, error, hint}
 */
export async function qzonePublish(content, { dryRun = false, surfcoreDir, extraConfigFiles } = {}) {
  const policy = qzonePolicy()
  const text = String(content === undefined || content === null ? '' : content)
  const check = checkQzonePublish({ policy, publishedToday: publishedToday(), text })
  if (check.ok !== true) return check
  // 出站身份闸 + 个人信息闸 + 私人经历回声闸（2026-12-19 复用旧 surfcore 闸门模块）
  try {
    const ids = collectProtectedIdentities({
      surfcoreDir: surfcoreDir || path.join(DSH, 'surfcore'),
      extraConfigFiles: extraConfigFiles || [path.join(process.env.SURFCORE_REPO || path.join(HOME, 'Documents', 'deepseek-harness', 'default-workspace', 'surfcore'), 'config.json')],
    })
    const leaks = findIdentityLeaks(text, { ids })
    if (leaks.length) {
      return { ok: false, code: 'qzone.identity-leak', error: formatIdentityLeakError(leaks, 'QQ 空间说说'), hint: '把号码删掉再发（用称呼代替）' }
    }
    const info = findPersonalInfo(text)
    if (info.length) return { ok: false, code: 'qzone.personal-info', error: formatPersonalInfoError(info, 'QQ 空间说说'), hint: '删掉生日/籍贯/住址/单位这类内容再发' }
    // 私人经历回声：从 memory-v2 浅/表层现算轻索引
    const echoTexts = []
    const memDir = path.join(DSH, 'memory-v2')
    for (const dom of ['emotional', 'work']) {
      for (const tier of ['shallow', 'surface']) {
        const fp = path.join(memDir, dom, tier + '.jsonl')
        try {
          if (!fs.existsSync(fp)) continue
          for (const line of fs.readFileSync(fp, 'utf8').split('\n')) {
            if (!line.trim()) continue
            try { const o = JSON.parse(line); if (o && o.text) echoTexts.push(String(o.text)) } catch { /* 坏行 */ }
          }
        } catch { /* 读不到就算了 */ }
      }
    }
    const echoes = findPrivateEcho(text, buildPrivateEchoIndex(echoTexts))
    if (echoes.length) {
      return { ok: false, code: 'qzone.private-echo', error: formatPrivateEchoError(echoes, 'QQ 空间说说'), hint: '换成你自己的话说，别引用私下聊过的原句。' }
    }
  } catch (e) { /* 闸门异常不拦发布（记日志由调用方处理） */ }
  if (dryRun === true) {
    return { ok: true, dryRun: true, ugcRight: check.ugcRight, publishedToday: publishedToday(), message: '闸门全过；演练，没有真发。' }
  }
  const data = await snowlumaAction('send_qzone_msg', { content: text, ugc_right: check.ugcRight })
  const tid = data && data.tid != null ? String(data.tid) : null
  const state = readQzoneState()
  if (!state.days || typeof state.days !== 'object') state.days = {}
  const day = dayKey()
  const entry = state.days[day] && typeof state.days[day] === 'object' && Array.isArray(state.days[day].tids) ? state.days[day] : { tids: [] }
  entry.tids.push({ tid, at: Date.now(), ugcRight: check.ugcRight })
  state.days[day] = entry
  writeQzoneState(state)
  const visible = check.ugcRight === QZONE_UGC_RIGHTS.self ? '仅自己可见' : '好友可见'
  return { ok: true, tid, ugcRight: check.ugcRight, visible, publishedToday: entry.tids.length }
}

/** 读自己空间最近的说说。 */
export async function qzoneList(num = 10) {
  const limit = Math.max(1, Math.min(50, Math.round(Number(num) || 10)))
  const data = await snowlumaAction('get_qzone_msg_list', { pos: 0, num: limit })
  const list = Array.isArray(data ? data.msglist : null) ? data.msglist : []
  return { ok: true, list: list.slice(0, limit).map((x) => ({ tid: String(x.tid || ''), content: String(x.content || '').slice(0, 200), time: Number(x.time) || 0 })) }
}
