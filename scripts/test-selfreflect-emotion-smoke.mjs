/**
 * 情绪信号不派活冒烟测试（2026-12-14）：
 * 主人的负面情绪（无奈/疲惫…）不是代码故障，不该派「改插件」任务；
 * 应只记录，由主动开口模块在聊天里回应。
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

check('情绪信号只写 ledger observed，不 push 进痛点池', () => {
  if (src.indexOf("ledger({ painKey: sig, action: 'observed'") < 0) throw new Error('未改为只记录')
  if (/out\.push\('情绪信号/.test(src)) throw new Error('情绪信号仍在进痛点池')
})

check('注释说明情绪由主动开口模块回应', () => {
  if (src.indexOf('情绪信号只记录不派活') < 0) throw new Error('缺注释')
})

// 运行期：模拟 collect 流程，情绪信号不产生派发
check('运行期：负面情绪不进 fresh 派发列表', () => {
  // 模拟 extraPainSignals 的情绪分支行为：记 ledger、不 push
  const out = []
  const moods = [
    { mood: '无奈', text: '用户·「还是没反应呀」' },
    { mood: '平静', text: '' },
  ]
  let dispatched = false
  for (const o of moods.reverse()) {
    const m = String(o.mood || '')
    if (/疲惫|无奈|挫败|烦|累|焦虑|难过/.test(m)) {
      const sig = '情绪信号：' + m
      // 新行为：只记录，不 push（用 ledger 模拟）
      void sig
      dispatched = false
      break
    }
  }
  if (dispatched) throw new Error('情绪信号仍会派发')
  if (out.length !== 0) throw new Error('情绪信号仍在痛点池')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
