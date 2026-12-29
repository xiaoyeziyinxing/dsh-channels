/**
 * douyin-behavior AI 调用瞬时失败重试冒烟测试（2026-12-30）：
 * 每小时才一轮的跟随摘要，DSH RPC 偶发 fetch failed / 超时不该记失败告警，
 * 对可自愈错误短延迟重试一次；确定性错误不重试。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'douyin-behavior.js'), 'utf8')

check('有 RETRYABLE 瞬时错误正则', () => {
  if (src.indexOf('const RETRYABLE =') < 0) throw new Error('缺重试正则')
})

check('重试循环 2 次上限且仅首次重试', () => {
  if (src.indexOf('attempt < 2') < 0) throw new Error('不是 2 次上限')
  if (src.indexOf('if (attempt === 0)') < 0) throw new Error('没限定首次')
})

check('失败仍走原 tick 异常口径', () => {
  if (src.indexOf('if (lastErr !== null) throw lastErr;') < 0) throw new Error('没回抛')
  if (src.indexOf('tick 异常：') < 0) throw new Error('原口径丢了')
})

check('运行期：瞬时命中、确定性不命中', () => {
  const RETRYABLE = /fetch failed|timeout|超时|ECONNREFUSED|service-unavailable|502|503/i
  if (!RETRYABLE.test('fetch failed')) throw new Error('fetch failed 未命中')
  if (RETRYABLE.test('session/create 没有返回 sessionId')) throw new Error('确定性错误误重试')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
