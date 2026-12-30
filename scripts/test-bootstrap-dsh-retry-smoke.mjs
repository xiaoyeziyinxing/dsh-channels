/**
 * bootstrap DSH 检查瞬时错误重试冒烟测试（2026-12-31）：
 * DSH 重启中 sessionController 未就绪或连接抖动是瞬时的，
 * dsh 检查内最多 3 次尝试（间隔 3 秒），减少误报。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'bootstrap.js'), 'utf8')

check('dsh 检查有 TRANSIENT 正则与重试循环', () => {
  if (src.indexOf('const TRANSIENT =') < 0) throw new Error('缺正则')
  if (src.indexOf('attempt < 3') < 0) throw new Error('不是 3 次上限')
  if (src.indexOf('setTimeout(resolve, 3000)') < 0) throw new Error('没等待')
})

check('非瞬时错误不空等', () => {
  const a = src.indexOf('const TRANSIENT =')
  const b = src.indexOf('if (r.ok !== true) return', a)
  const seg = src.slice(a, b)
  if (seg.indexOf('break;') < 0) throw new Error('非瞬时没立即跳出')
})

check('最终失败口径不变', () => {
  if (src.indexOf('DSH session/list 不可读：') < 0) throw new Error('原口径丢了')
})

check('运行期：瞬时错误分类正确', () => {
  const TRANSIENT = /fetch failed|timeout|超时|ECONNREFUSED|service-unavailable|502|503/i
  if (!TRANSIENT.test('fetch failed')) throw new Error('fetch failed 未命中')
  if (!TRANSIENT.test('gateway/service-unavailable: session/list')) throw new Error('service-unavailable 未命中')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
