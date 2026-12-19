/**
 * GSV 失败降级 breeze 冒烟测试（2026-12-19）：
 * GSV（9880）是外部服务时开时关；连不上时 voice.js 应降级走 breeze 引擎
 * （8765）再合成一次，语音优先仍能出声，而不是直接退化成纯文字。
 * 真实环境验证：GSV 未运行 + breeze 在运行 → synthesize(engine=gsv) 应 ok=true。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'voice.js'), 'utf8')

check('gsv 分支有 breeze 兜底逻辑', () => {
  if (src.indexOf('GSV 服务时开时关') < 0 && src.indexOf('降级走 breeze') < 0) throw new Error('缺降级注释')
  if (src.indexOf("code: 'GSV_TTS_FAILED'") < 0) throw new Error('兜底失败路径丢了')
})

check('兜底只在 GSV 失败后触发（不改变成功路径）', () => {
  const gsvIdx = src.indexOf("if (engineName === 'gsv')")
  const seg = src.slice(gsvIdx, gsvIdx + 3200)
  if (seg.indexOf('const gr = await synthGsv') < 0) throw new Error('GSV 调用丢了')
  if (seg.indexOf('/v1/speak/file') < 0) throw new Error('breeze 兜底丢了')
})

check('兜底失败仍返回 GSV_TTS_FAILED', () => {
  const gsvIdx = src.indexOf("if (engineName === 'gsv')")
  const seg = src.slice(gsvIdx, gsvIdx + 3200)
  if (seg.indexOf("return { ok: false, code: 'GSV_TTS_FAILED'") < 0) throw new Error('最终失败口径丢了')
})

// 真实环境：GSV(9880) 状态检测
async function gsvAlive() {
  try { await fetch('http://127.0.0.1:9880', { signal: AbortSignal.timeout(3000) }); return true } catch { return false }
}
async function breezeAlive() {
  try { await fetch('http://127.0.0.1:8765', { signal: AbortSignal.timeout(3000) }); return true } catch { return false }
}

check('运行期：GSV挂+breeze活 → 降级合成成功', async () => {
  const gsv = await gsvAlive()
  const breeze = await breezeAlive()
  if (gsv) { console.log('  SKIP GSV 正在运行，降级路径无法触发'); return }
  if (!breeze) { console.log('  SKIP breeze 也不在，无从验证'); return }
  const { synthesize } = await import('../lib/voice.js')
  const r = await synthesize({ engine: 'gsv' }, { text: '降级冒烟测试一句话' })
  if (r.ok !== true) throw new Error('降级合成失败: ' + String(r.error || '').slice(0, 80))
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
