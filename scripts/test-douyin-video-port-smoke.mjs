/**
 * 抖音视频抓直链端口兜底冒烟测试（2026-12-19）：
 * fetchVideoFile 入参端口常漂移（浏览器实际在 9334），
 * 应复用 resolveDouyinPort 找已活的抖音浏览器，而不是死盯入参端口报 fetch failed。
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

const dm = fs.readFileSync(path.join(ROOT, 'lib', 'douyin-dm.js'), 'utf8')
const vid = fs.readFileSync(path.join(ROOT, 'lib', 'douyin-video.js'), 'utf8')

check('resolveDouyinPort 已导出', () => {
  if (dm.indexOf('export async function resolveDouyinPort') < 0) throw new Error('未导出')
})

check('fetchVideoFile 引入并调用 resolveDouyinPort', () => {
  if (vid.indexOf('resolveDouyinPort } from') < 0) throw new Error('未引入')
  if (vid.indexOf('livePort = await resolveDouyinPort(port)') < 0) throw new Error('未调用')
})

check('找不到浏览器时返回结构化 why', () => {
  if (vid.indexOf("why: 'no-douyin-browser'") < 0) throw new Error('无结构化失败')
})

check('pollOnce 复用 resolveDouyinPort', () => {
  if (dm.indexOf('port = await resolveDouyinPort(port)') < 0) throw new Error('pollOnce 未复用')
})

check('运行期：resolveDouyinPort 能找到活浏览器（有实例时）', async () => {
  let hasBrowser = false
  for (const p of [9334, 9227, 9222]) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(3000) })).json()
      if (Array.isArray(list)) {
        if (list.some((t) => t && t.type === 'page' && String(t.url).includes('douyin.com'))) { hasBrowser = true; break }
      }
    } catch (e) { /* 该端口无实例 */ }
  }
  if (!hasBrowser) { console.log('  SKIP 本机无抖音浏览器实例'); return }
  const { resolveDouyinPort } = await import('../lib/douyin-dm.js')
  const p = await resolveDouyinPort(9227)
  if (!(Number(p) > 0)) throw new Error('没找到端口: ' + p)
})

console.log('RESULT pass=' + pass + ' fail=' + fail)
process.exit(fail === 0 ? 0 : 1)
