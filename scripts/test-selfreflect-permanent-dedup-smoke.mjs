/**
 * 自省永久去重冒烟测试（2026-12-14）：
 * 验证同一痛点在 ledger 里记过后不再被派，避免历史告警每轮复发。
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

check('去重逻辑改为 seen.has 永久判定', () => {
  if (src.indexOf('if (seen.has(key) === true) continue') < 0) throw new Error('未永久去重')
})

check('不再用 DEUP_MS 时间窗判定 fresh', () => {
  if (src.indexOf('now - Number(t) > DEUP_MS') >= 0) throw new Error('仍有时间窗判定')
})

check('去重说明注释存在', () => {
  if (src.indexOf('同一痛点只派一次') < 0) throw new Error('缺注释')
})

// 运行期：模拟 seen.has 判定
check('运行期：记过的痛点被跳过，新痛点放行', () => {
  const seen = new Map([['pain-A', 1000], ['pain-B', 2000]])
  const last = ['pain-A', 'pain-B', 'pain-C']
  const fresh = []
  for (const key of last) {
    if (seen.has(key) === true) continue
    fresh.push(key)
  }
  if (fresh.length !== 1 || fresh[0] !== 'pain-C') throw new Error('去重结果不对：' + JSON.stringify(fresh))
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
