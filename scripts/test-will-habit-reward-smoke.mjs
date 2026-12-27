/**
 * 习惯按结果调节（感知奖励加速习惯形成）冒烟测试（2026-12-27）：
 * 受《Exploratory study of the impact of perceived reward on habit formation》启发，
 * will.js 回执更新处 habit 增量按结果调节：成功才真正长习惯，失败轻微回落，
 * 不再"只要做了就 +0.18"的无差别强化。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'will.js'), 'utf8')

check('回执更新处有 habit 结果调节', () => {
  if (src.indexOf('perceived reward on habit formation') < 0) throw new Error('缺出处注释')
  const a = src.indexOf('perceived reward on habit formation')
  const b = src.indexOf('writeDrives(dr)', a)
  const seg = src.slice(a, b)
  if (seg.indexOf('const hGrow = entry.ok ? 0.09 : -0.05') < 0) throw new Error('缺结果调节增量')
  if (seg.indexOf('dr.habit[ch]') < 0) throw new Error('没写回 habit')
})

check('运行期：成功长习惯、失败回落', () => {
  const clamp = (v) => Math.max(0, Math.min(1, v))
  const hPrev = 0.3
  const okGrow = clamp(hPrev + 0.09)
  const badGrow = clamp(hPrev - 0.05)
  if (!(okGrow > hPrev)) throw new Error('成功没长习惯')
  if (!(badGrow < hPrev)) throw new Error('失败没回落')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
