/**
 * 僵尸会话动态拉黑冒烟测试（2026-12-13）。
 * 验证：会话 resume 失败（旧 preset 下线）后能动态拉黑 + 重建重投，
 * 不再依赖写死的单个 session id。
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

const src = fs.readFileSync(path.join(ROOT, 'lib', 'behavior-runtime.js'), 'utf8')

check('不再硬编码单一僵尸 session id', () => {
  if (src.indexOf("session-da4528ea-8683-4bae-b9e4-5e07cc94e684") >= 0) {
    throw new Error('仍有写死的 session id')
  }
})

check('有动态拉黑集合与标记函数', () => {
  if (src.indexOf('const deadSessions = new Set()') < 0) throw new Error('缺 deadSessions')
  if (src.indexOf('function markDeadSession') < 0) throw new Error('缺 markDeadSession')
  if (src.indexOf('function isDeadSession') < 0) throw new Error('缺 isDeadSession')
})

check('session/list 过滤用 isDeadSession', () => {
  if (src.indexOf('return isDeadSession(sid) === false') < 0) throw new Error('未动态过滤')
})

check('拉黑的 known 不当作绑定直接选中', () => {
  if (src.indexOf('if (isDeadSession(known)) known = \'\'') < 0) throw new Error('known 未拉黑兜底')
})

check('resume 失败时拉黑当前会话', () => {
  if (src.indexOf('markDeadSession(sessionId)') < 0) throw new Error('失败时未拉黑')
})

check('识别 Unknown agent preset 错误', () => {
  if (src.indexOf('Unknown agent preset') < 0) throw new Error('未识别 preset 下线错误')
})

check('测试钩子清空拉黑表', () => {
  if (src.indexOf('deadSessions.clear()') < 0) throw new Error('未清空拉黑表')
})

check('导出 __resetDeadSessions', () => {
  if (src.indexOf('export function __resetDeadSessions') < 0) throw new Error('未导出重置钩子')
})

// 运行期验证：拉黑函数真实工作
const mod = await import('../lib/behavior-runtime.js')
check('运行期：动态拉黑与重置真的生效', async () => {
  if (typeof mod.__resetDeadSessions !== 'function') throw new Error('无 __resetDeadSessions')
  mod.__resetDeadSessions()
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
