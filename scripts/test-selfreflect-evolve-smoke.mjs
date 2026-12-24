/**
 * 主动进化与故障维修分通道措辞冒烟测试（2026-12-24）：
 * 受 RAISE 双组件记忆启发，学习进化提议不是 bug，不该套「自检到问题/定位根因」模板；
 * 仍走同一套安全闸/备份/测试/发布约束。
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

check('有 isEvolve 分流判定', () => {
  if (src.indexOf("const isEvolve = painKey.indexOf('主动进化：') === 0") < 0) throw new Error('缺分流')
})

check('进化分支不带「自检到问题」故障措辞', () => {
  const a = src.indexOf("const isEvolve = painKey.indexOf('主动进化：') === 0")
  const b = src.indexOf('if (FORBIDDEN.test(painKey))', a)
  const seg = src.slice(a, b)
  const evolveSeg = seg.slice(0, seg.indexOf(": ('自我迭代"))
  if (evolveSeg.indexOf('自检到问题') >= 0) throw new Error('进化仍套故障措辞')
  if (evolveSeg.indexOf('定位根因') >= 0) throw new Error('进化仍要求定位根因')
})

check('进化与故障都保留安全约束', () => {
  const a = src.indexOf("const isEvolve = painKey.indexOf('主动进化：') === 0")
  const b = src.indexOf('if (FORBIDDEN.test(painKey))', a)
  const seg = src.slice(a, b)
  const hits = seg.split('不许碰凭据/密钥/安全闸').length - 1
  if (hits !== 2) throw new Error('安全约束分支数不对: ' + hits)
})

// 运行期
check('运行期：进化/故障分流正确', () => {
  const isEvolve = (k) => k.indexOf('主动进化：') === 0
  const e = '主动进化：把学到的东西用起来【读到文献《From LLM to Conversational Agent》】'
  const f = '[bili-scheduler] tick 异常：fetch failed'
  if (!isEvolve(e)) throw new Error('进化未被识别')
  if (isEvolve(f)) throw new Error('故障被误判为进化')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
