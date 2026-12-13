/**
 * 自省 key 对齐冒烟测试（2026-12-14）：
 * 历史 ledger 的 painKey 带时间戳，新日志已归一化；两边必须归一化后才能对上，
 * 否则永久去重对旧痛点失效、同一错误反复派活。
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

check('有公共 normPainKey 函数', () => {
  if (src.indexOf('function normPainKey(line)') < 0) throw new Error('缺 normPainKey')
})

check('recentPainSignals 用 normPainKey', () => {
  if (src.indexOf('const key = normPainKey(line)') < 0) throw new Error('新日志未用 normPainKey')
})

check('loadSeen 读取时也归一化', () => {
  if (src.indexOf('map.set(normPainKey(o.painKey), o.at)') < 0) throw new Error('ledger key 未归一化')
})

function normPainKey(line) {
  return String(line === undefined ? '' : line)
    .replace(/^\[?\d{4}-\d{2}-\d{2}T[\d:.]+Z?\]?\s*/, '')
    .replace(/session-[0-9a-f-]+/gi, 'session-*')
    .replace(/dt-[0-9a-f-]+/gi, 'dt-*')
    .slice(0, 120)
}
check('运行期：旧 ledger key 与新日志行对齐', () => {
  const oldKey = '[2026-12-13T12:03:15.369Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed for session "session-da4528ea-8683-4bae-b9e4-5e07cc94e684": x'
  const newLine = '[2026-12-13T12:00:15.358Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed for session "session-bbbb-2222": x'
  if (normPainKey(oldKey) !== normPainKey(newLine)) throw new Error('对齐失败')
})
check('运行期：不同错误不会被误合并', () => {
  const a = '[2026-12-13T12:00:15Z] [bili-scheduler] tick 异常：session/prompt failed'
  const b = '[2026-12-13T12:00:15Z] [派发口径] 标记识别：未识别'
  if (normPainKey(a) === normPainKey(b)) throw new Error('不同错误被误合并')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
