// will-viz.mjs — 自主意志中枢可视化（2026-12-22）
// 数据：will.js 的 willPayload()。页面自包含，深色星图风格。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { willPayload } from './will.js'

const __dir = dirname(fileURLToPath(import.meta.url))
function template() {
  return readFileSync(join(__dir, 'will-viz.template.html'), 'utf8')
}

export function willVizPayload() {
  const p = willPayload()
  return { ok: true, ...p }
}

export function renderWillHtml(payload) {
  const data = JSON.stringify(payload).replace(/</g, '\\u003c')
  return template().replace('__PAYLOAD__', () => data)
}

export default { renderWillHtml, willVizPayload }
