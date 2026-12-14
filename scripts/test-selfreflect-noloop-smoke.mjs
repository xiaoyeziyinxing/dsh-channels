/**
 * 自省断环冒烟测试（2026-12-14）：
 * 自省自己打的「已派自我修复：…」日志里带着原始痛点文本，会再次命中 PAIN，
 * 形成「派一次→产生新痛点→再派」的无限循环（同一告警被派 8~11 次的根因）。
 * 修法：recentPainSignals 入口跳过含 [自省] 的行。
 * 编码约定：不使用 && / || / ??。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
let pass = 0
let fail = 0
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); pass += 1 }
  catch (e) { console.log('FAIL ' + name + ' :: ' + (e && e.message ? e.message : e)); fail += 1 }
}
const src = fs.readFileSync(path.join(ROOT, 'lib', 'self-reflect.js'), 'utf8')

check('入口跳过 [自省] 行', () => {
  if (src.indexOf("if (line.indexOf('[自省]') >= 0) continue") < 0) throw new Error('未跳过自省日志')
})

// 运行期：模拟 recentPainSignals 的过滤链
const PAIN = [
  /轮次异常|轮次失败|resume failed|Unknown agent|session\/prompt failed/,
  /派发口径[\s\S]{0,40}失败|rejected/,
  /会话映射写盘失败|绑定会话已失效/,
  /记忆写入失败|情绪联动失败/,
  /语音合成失败|fetch failed|502/,
]
const SELF_HEALED = /会话已失效[^\n]*清绑定重建|会话已失效[^\n]*拉黑并重建|重建会话后重投|已清除，下轮自动重建/
function wouldDispatch(line) {
  if (line.indexOf('[自省]') >= 0) return false
  if (!PAIN.some((r) => r.test(line))) return false
  if (SELF_HEALED.test(line)) return false
  return true
}

check('运行期：自省日志不触发派发（断环）', () => {
  const line = '[2026-12-13T18:46:34.329Z] [自省] 已派自我修复：[2026-12-13T12:10:15.221Z] [behavior] bili 会话已失效（session/prompt failed: gateway'
  if (wouldDispatch(line)) throw new Error('自省日志仍会触发派发，环没断')
})

check('运行期：真实错误仍会派发', () => {
  const line = '[2026-12-13T12:10:15.420Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed'
  if (!wouldDispatch(line)) throw new Error('真实错误被漏掉')
})

check('运行期：自愈恢复日志仍被跳过', () => {
  const line = '[2026-12-13T12:10:15.221Z] [behavior] bili 会话已失效（session/prompt failed: gateway/），清绑定重建'
  if (wouldDispatch(line)) throw new Error('自愈日志仍会派发')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
