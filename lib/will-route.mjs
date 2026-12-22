// will-route.mjs — 意志中枢可视化路由（/dsh-will、/dsh-will/data）
import { renderWillHtml, willVizPayload } from './will-viz.mjs'

export function mountWillRoute(ws, log) {
  const note = typeof log === 'function' ? log : () => {}
  if (!ws || typeof ws.register !== 'function') return false
  const send = (res, code, body, type) => {
    try {
      if (typeof res.setHeader === 'function') res.setHeader('Content-Type', type || 'text/plain; charset=utf-8')
      if (typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
      if (typeof res.writeHead === 'function') res.writeHead(code)
      if (typeof res.end === 'function') res.end(body)
    } catch (e) { note('[will-route] send err ' + String(e && e.message ? e.message : e)) }
  }
  const trusted = (req) => {
    const h = String((req && req.headers ? req.headers : {}).host || '').toLowerCase().replace(/:[0-9]+$/, '')
    return !h || h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
  }
  try {
    ws.register({ kind: 'exact', path: '/dsh-will', handler: async (req, res) => {
      if (!trusted(req)) return send(res, 403, 'forbidden')
      return send(res, 200, renderWillHtml(willVizPayload()), 'text/html; charset=utf-8')
    } })
    ws.register({ kind: 'exact', path: '/dsh-will/data', handler: async (req, res) => {
      if (!trusted(req)) return send(res, 403, '{}', 'application/json; charset=utf-8')
      return send(res, 200, JSON.stringify(willVizPayload()), 'application/json; charset=utf-8')
    } })
    note('[will-route] 意志中枢路由已挂载：/dsh-will')
    return true
  } catch (e) {
    note('[will-route] 挂载失败：' + String(e && e.message ? e.message : e))
    return false
  }
}
