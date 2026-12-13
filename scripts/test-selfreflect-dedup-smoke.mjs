/**
 * 自省去重冒烟测试（2026-12-13）：
 * 1. 自愈恢复日志不算痛点（修好了不反复派活）；
 * 2. 同类错误换个时间戳/session id 归一化后是同一个 key（去重窗口生效）。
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

check('有自愈日志排除规则', () => {
  if (src.indexOf('const SELF_HEALED') < 0) throw new Error('缺 SELF_HEALED')
  if (src.indexOf('if (SELF_HEALED.test(line)) continue') < 0) throw new Error('未跳过自愈日志')
})

check('痛点 key 归一化时间戳', () => {
  if (src.indexOf("replace(/^\\[?\\d{4}-\\d{2}-\\d{2}T") < 0) throw new Error('未去时间戳')
})

check('痛点 key 归一化 session/dt id', () => {
  if (src.indexOf("replace(/session-[0-9a-f-]+/gi, 'session-*')") < 0) throw new Error('未归一化 session id')
})

// 运行期：模拟 recentPainSignals 的归一化 + 自愈过滤
const SELF_HEALED = /会话已失效[^\n]*清绑定重建|会话已失效[^\n]*拉黑并重建|重建会话后重投|已清除，下轮自动重建/;
function norm(line) {
  return line
    .replace(/^\[?\d{4}-\d{2}-\d{2}T[\d:.]+Z?\]?\s*/, '')
    .replace(/session-[0-9a-f-]+/gi, 'session-*')
    .replace(/dt-[0-9a-f-]+/gi, 'dt-*')
    .slice(0, 120);
}
check('运行期：自愈日志被跳过', () => {
  const line = '[2026-12-13T08:14:51.890Z] [behavior] bili 会话已失效（session/prompt failed: gateway/），清绑定重建';
  if (!SELF_HEALED.test(line)) throw new Error('自愈日志未被识别');
})
check('运行期：同类错误归一化后同 key', () => {
  const a = '[2026-12-13T04:04:30.777Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed for session "session-da4528ea-8683-4bae-b9e4-5e07cc94e684": x';
  const b = '[2026-12-13T08:14:52.052Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed for session "session-aaaaaaaa-1111-2222-3333-444444444444": x';
  if (norm(a) !== norm(b)) throw new Error('归一化后 key 不同');
})
check('运行期：真痛点不被误跳过', () => {
  const line = '[2026-12-13T04:04:30.777Z] [bili-scheduler] tick 异常：session/prompt failed: gateway/internal: resume failed';
  if (SELF_HEALED.test(line)) throw new Error('真痛点被误跳过');
})

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail === 0 ? 0 : 1)
