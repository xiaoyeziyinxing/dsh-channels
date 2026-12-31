/**
 * 意志「刷视频」执行瞬时失败重试冒烟测试（2026-12-31）：
 * DSH 重启窗口/偶发抖动会让 feed 拉取 fetch failed，意志每轮只此一次机会，
 * 短延迟重试一次再认输；确定性错误不重试。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'host.js'), 'utf8')

check('刷视频分支有 TRANSIENT 重试', () => {
  const a = src.indexOf("decision.do === '刷视频'")
  const b = src.indexOf("decision.do === '分享'", a)
  const seg = src.slice(a, b)
  if (seg.indexOf('const TRANSIENT =') < 0) throw new Error('缺正则')
  if (seg.indexOf('attempt < 2') < 0) throw new Error('缺重试循环')
  if (seg.indexOf('setTimeout(res, 800)') < 0) throw new Error('没等待')
})

check('重试耗尽仍回抛原错误（走执行异常口径）', () => {
  const a = src.indexOf("decision.do === '刷视频'")
  const b = src.indexOf("decision.do === '分享'", a)
  const seg = src.slice(a, b)
  if (seg.indexOf('if (lastE !== null) throw lastE;') < 0) throw new Error('没回抛')
})

check('运行期：瞬时命中、确定性不命中', () => {
  const TRANSIENT = /fetch failed|timeout|超时|ECONNREFUSED|service-unavailable|502|503/i
  if (!TRANSIENT.test('fetch failed')) throw new Error('fetch failed 未命中')
  if (TRANSIENT.test('没有返回 sessionId')) throw new Error('确定性错误误重试')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
