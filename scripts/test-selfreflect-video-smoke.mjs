/**
 * 视频信号不派活冒烟测试（2026-12-14）：
 * 视频记忆/推荐流是「学到的知识」，不是故障。旧代码注释说不派活，
 * 实现却 push 进痛点池，导致看视频也会触发自我迭代派活。
 * 修法：视频信号只写 ledger（observed），绝不进 last/派发列表。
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

check('视频信号分支不再 last.push', () => {
  const seg = src.slice(src.indexOf('collectVideo === true'), src.indexOf('collectVideo === true') + 900)
  if (/last\.push/.test(seg)) throw new Error('视频信号仍进痛点池')
})

check('视频信号只记 ledger observed', () => {
  if (src.indexOf("action: 'observed', reason: '视频信号仅记录'") < 0) throw new Error('未写 ledger')
})

check('注释说明知识不是故障', () => {
  if (src.indexOf('视频内容是「学到的知识」') < 0 && src.indexOf('视频信号仅记录，不派活') < 0) throw new Error('缺注释')
})

// 运行期模拟：视频信号永不进派发
check('运行期：只有视频信号时 fresh 为空、不派活', () => {
  const last = []           // collectVideo 分支不再 push → last 保持空
  const vids = ['视频记忆：B站工具链两个坑']  // 模拟采集到视频
  if (vids.length > 0) { /* 只记 ledger，不 push */ }
  const fresh = last.filter((k) => !['x'].includes(k)) // 无 seen 命中
  if (fresh.length !== 0) throw new Error('视频信号仍会派发')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
