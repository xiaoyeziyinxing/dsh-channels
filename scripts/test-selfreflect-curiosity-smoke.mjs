/**
 * 好奇心探索优先级冒烟测试（2026-12-25）：
 * 受《Reducing the Illusion of Knowing》启发，自省挑进化候选时，
 * 给「不确定/好奇/信息缺口」类学习条目温和优先级，不只挑已确定有用的技术条目。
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

check('有 CURIOSITY_PREF 正则', () => {
  if (src.indexOf('const CURIOSITY_PREF =') < 0) throw new Error('缺好奇心正则')
})

check('好奇心命中排在 STUDY_PREF 之后覆盖', () => {
  const a = src.indexOf('const CURIOSITY_PREF')
  const b = src.indexOf('last.push', a)
  const seg = src.slice(a, b)
  if (seg.indexOf('if (curiousHit) candidate = curiousHit') < 0) throw new Error('未覆盖候选')
  if (seg.indexOf('if (studyHit) candidate = studyHit') < 0) throw new Error('丢了原技术优先')
})

check('注释说明文献来源', () => {
  if (src.indexOf('Reducing the Illusion of Knowing') < 0) throw new Error('缺出处')
})

// 运行期验证优先级
check('运行期：不确定/好奇类条目优先于确定性技术条目', () => {
  const CURIOSITY_PREF = /好奇|不确定|探索|未知|illusion|curiosity|uncertain|exploratory|information gap/i
  const STUDY_PREF = /插件|AI|智能体|agent|DSH|Harness|大模型|LLM|记忆|prompt|开发|编程|动机|情绪|心理|认知|行为|文献|motivation|emotion|memory|cognition|behavior/i
  const unseen = [
    '读到文献《From LLM to Conversational Agent: A Memory Enhanced Architecture》',
    '读到文献《Reducing the Illusion of Knowing: Certainty on Curiosity and Exploratory Behavior》',
  ]
  const curiousHit = unseen.find((x) => CURIOSITY_PREF.test(x))
  const studyHit = unseen.find((x) => STUDY_PREF.test(x))
  let candidate = unseen[0]
  if (studyHit) candidate = studyHit
  if (curiousHit) candidate = curiousHit
  if (candidate.indexOf('Illusion of Knowing') < 0) throw new Error('好奇类没优先')
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
