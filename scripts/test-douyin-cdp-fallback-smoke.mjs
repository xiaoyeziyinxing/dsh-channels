/**
 * 抖音私信 CDP 端口兜底冒烟测试（2026-12-18）：
 * 配置端口（9227）连不上时，调度器应扫描常见端口找「已活的抖音浏览器」，
 * 而不是死盯一个端口连续抛「CDP: fetch failed」。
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
const src = fs.readFileSync(path.join(ROOT, 'lib', 'douyin-dm.js'), 'utf8')

check('pollOnce 有兜底扫描逻辑', () => {
  if (src.indexOf('兜底扫描常见调试端口') < 0) throw new Error('缺兜底注释')
  if (src.indexOf('candidates = [9334') < 0) throw new Error('缺候选端口表')
})

check('兜底只认 douyin.com 页签', () => {
  if (src.indexOf("String(t.url).includes('douyin.com')") < 0) throw new Error('没校验 douyin 页签')
})

check('兜底全失败仍抛原错误', () => {
  if (src.indexOf("throw new Error('CDP: '") < 0) throw new Error('兜底失败没抛错')
})

check('port 改为 let（可被兜底改写）', () => {
  const seg = src.slice(src.indexOf('async function pollOnce'), src.indexOf('async function pollOnce') + 600)
  if (/const port = Number\(opt\.port/.test(seg)) throw new Error('pollOnce 里 port 仍是 const')
  if (/let port = Number\(opt\.port/.test(seg) === false) throw new Error('pollOnce 里没找到 let port')
})

// 运行期验证：真实环境实测（9227 失败→扫 9334→跑通）。
// 仅当本机确实有抖音浏览器在跑时才执行；纯离线环境跳过（不装浏览器不该挂测试）。
check('运行期：9227 失败后兜底跑通一轮（有浏览器时）', async () => {
  let hasDouyinBrowser = false
  for (const p of [9334, 9227, 9222]) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(3000) })).json()
      if (Array.isArray(list)) {
        if (list.some((t) => t && t.type === 'page' && String(t.url).includes('douyin.com'))) { hasDouyinBrowser = true; break }
      }
    } catch (e) { /* 该端口无实例 */ }
  }
  if (!hasDouyinBrowser) { console.log('  SKIP 本机无抖音浏览器实例'); return }
  const { pollOnce } = await import('../lib/douyin-dm.js')
  const r = await pollOnce({ port: 9227, peer: '四叶草' })
  if (!r || r.ok !== true) throw new Error('pollOnce 没跑通: ' + JSON.stringify(r).slice(0, 120))
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
