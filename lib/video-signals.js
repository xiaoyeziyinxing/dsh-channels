/**
 * 视频信息源（2026-12-12）：让自省能"看视频学东西"。
 *
 * 轻量方案（不下载视频、不跑转写，定时自省扛得住）：
 *   · B站：调现成 feedPopular（推荐流）拿标题+UP+简介，挑跟"插件/AI/DSH/开发"相关的；
 *   · 抖音：从 V2 记忆里读 contentKind=video 的条目（之前刷到/存过的视频内容）。
 *
 * 红线：视频内容只当外界线索（补位），不直接派活改代码；带密钥样式的丢掉。
 * 编码约定：不使用 && / || / ??。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const HOME = os.homedir()
const DS_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh')
const WS = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '..')

function readChannels() {
  try { return JSON.parse(fs.readFileSync(path.join(DS_HOME, 'surfcore', 'channels.json'), 'utf8').replace(/^\uFEFF/, '')) } catch (e) { return {} }
}
const BAD = /(ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|cookie[:=]|token[:=]|密码[:=])/i
const RELEVANT = /插件|AI|智能体|agent|DSH|Harness|开发|编程|代码|模型|prompt|自动化|agent.?soul|自我迭代|记忆|大模型|LLM|深度学习|机器学习|神经网络|RAG|微调|开源|教程|源码/i
// 学习向强信号：命中优先采（主人 2026-12-22 要求：视频别只娱乐，要挑 DSH插件/AI 类学习）
const STUDY = /插件|智能体|agent|DSH|Harness|大模型|LLM|深度学习|机器学习|微调|RAG|prompt|AI编程|开源项目|源码解读/i

/** B站推荐流：调现成 api.js，拿相关视频标题。 */
async function biliVideos(log) {
  const out = []
  try {
    const cfg = readChannels()
    const credRaw = cfg && cfg.channels && cfg.channels.bili && cfg.channels.bili.credFile
    if (!credRaw) return out
    const cred = String(credRaw).replace(/\$DSH_HOME|%DSH_HOME%/g, DS_HOME)
    const apiUrl = pathToFileURL(path.join(WS, 'lib', 'bili', 'api.js')).href
    const api = await import(apiUrl)
    const r = await api.feedPopular(cred, { pageSize: 12 })
    if (!r || r.ok !== true || !Array.isArray(r.items)) return out
    // 2026-12-22：两轮挑选——先挑学习向强信号（配额4），不够再放宽到一般相关（补2条）。
    const study = [], other = []
    for (const it of r.items) {
      const title = String(it.title || '').trim()
      if (!RELEVANT.test(title)) continue  // 只看标题，desc 太长易误命中
      const line = 'B站视频：' + title.slice(0, 45) + (it.up ? '（UP:' + String(it.up).slice(0, 12) + '）' : '')
      if (STUDY.test(title)) study.push(line)
      else other.push(line)
    }
    out.push(...study.slice(0, 4))
    if (out.length < 4) out.push(...other.slice(0, 4 - out.length))
  } catch (e) { /* 调用失败静默跳过 */ }
  return out
}

/** 抖音：从 V2 记忆里读已存的视频内容（contentKind=video）。 */
function douyinFromMemory() {
  const out = []
  const dir = path.join(DS_HOME, 'memory-v2')
  try {
    for (const dom of ['work', 'emotional']) {
      for (const tier of ['surface', 'shallow', 'long']) {
        const f = path.join(dir, dom, tier + '.jsonl')
        if (!fs.existsSync(f)) continue
        for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean)) {
          try {
            const o = JSON.parse(line)
            const ck = String(o.contentKind || '')
            const t = String(o.text || '').trim()
            if (ck !== 'video' || t === '' || t.length < 20) continue
            if (/已发|已写|写入数据库|rpid=|dyn |核对完成|发布/.test(t)) continue  // 排除工作流水
            if (!RELEVANT.test(t)) continue
            out.push('视频记忆：' + t.replace(/\s+/g, ' ').slice(0, 55))
            if (out.length >= 2) return out
          } catch (e) { /* 跳过坏行 */ }
        }
      }
    }
  } catch (e) { /* 读不到就算了 */ }
  return out
}

/** 汇总视频信号（只读，失败静默降级）。 */
export async function collectVideoSignals(options) {
  const o = options ? options : {}
  const log = typeof o.log === 'function' ? o.log : () => {}
  const signals = []
  signals.push(...douyinFromMemory())
  try { signals.push(...(await biliVideos(log))) } catch (e) { /* 忽略 */ }
  return signals.filter((s) => !BAD.test(s)).slice(0, 5)
}

export default { collectVideoSignals };
