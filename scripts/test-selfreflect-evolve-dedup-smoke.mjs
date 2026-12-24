/**
 * 主动进化去重键对齐冒烟测试（2026-12-24）：
 * ledger 存的是「主动进化：…【学习条目片段】」包装后的归一化 painKey，
 * 旧代码拿原始学习文本 x 去 seenNow.has(x)，永远对不上 → 同一文献反复派活。
 * 修法：按实际派发包装键判重，同时兼容历史存原文的记录。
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

check('有 evolveKey 包装键函数', () => {
  if (src.indexOf('const evolveKey = (x) =>') < 0) throw new Error('缺 evolveKey')
})

check('有 isEvolveSeen 双向判重', () => {
  if (src.indexOf('const isEvolveSeen = (x) =>') < 0) throw new Error('缺 isEvolveSeen')
  if (src.indexOf('seenNow.has(normPainKey(x))') < 0) throw new Error('没兼容历史原文')
  if (src.indexOf('seenNow.has(evolveKey(x))') < 0) throw new Error('没判包装键')
})

check('unseen 使用 isEvolveSeen', () => {
  if (src.indexOf('isEvolveSeen(x) === false') < 0) throw new Error('unseen 仍用旧判重')
})

// 运行期：用真实 ledger 验证
function normPainKey(line) {
  let s = String(line || '')
  s = s.replace(/^\[?\d{4}-\d{2}-\d{2}[T ][^\]]*\]?\s*/, '')
  s = s.replace(/session-[0-9a-f-]+/gi, '').replace(/dt-[0-9a-f-]+/gi, '')
  return s.trim().slice(0, 120)
}
const ledgerFile = 'C:/Users/18109/.dsh/surfcore/channels-state/autonomy-ledger.jsonl'

check('运行期：真实 ledger 里已派文献不再重复派（有账本时）', () => {
  if (!fs.existsSync(ledgerFile)) { console.log('  SKIP 无账本'); return }
  const rows = fs.readFileSync(ledgerFile, 'utf8').split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
  const seen = new Set()
  for (const o of rows) {
    if (o && o.painKey) seen.add(normPainKey(o.painKey))
  }
  const x = '读到文献《From LLM to Conversational Agent: A Memory Enhanced Architecture with Fine-Tuning of Large Language Models》'
  const evolveKey = (t) => normPainKey('主动进化：把学到的东西用起来【' + String(t).slice(0, 70) + '】。判断它能不能让 channel 或记忆系统更好；能就做一个小而稳的改进，不能就说明原因、别硬改。')
  if (seen.has(normPainKey(x)) === false) {
    if (seen.has(evolveKey(x)) === false) throw new Error('包装键也未命中，去重仍失效')
  }
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
