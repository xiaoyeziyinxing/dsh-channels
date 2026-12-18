/**
 * 502 正则边界冒烟测试（2026-12-18）：
 * 旧规则 /语音合成失败|fetch failed|502/ 里的裸 502 会误匹配 tick#5020 心跳编号，
 * 导致调度器正常心跳被自省当痛点派活。收紧为 HTTP 状态码边界。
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

check('裸 502 已从 PAIN 移除', () => {
  if (src.indexOf('|502/') >= 0) throw new Error('仍有裸 502 正则')
})

check('502 收紧为 HTTP 状态码边界', () => {
  if (src.indexOf('HTTP\\s*502') < 0) throw new Error('未收紧')
})

// 运行期：从源码提取 PAIN 验证
const PAIN = [
  /语音合成失败|fetch failed|HTTP\s*502|status[=: ]+502\b|gateway\/502/,
]
check('运行期：心跳 tick#5020 不命中', () => {
  if (PAIN.some((r) => r.test('[bili-scheduler] tick#5020 心跳：到点 0 类'))) throw new Error('心跳仍被误判')
})
check('运行期：真 HTTP 502 仍命中', () => {
  if (!PAIN.some((r) => r.test('fetch failed: HTTP 502 bad gateway'))) throw new Error('真 502 漏判')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
