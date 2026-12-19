// v2-star-route.mjs — 星图路由挂载，三条路兜底 + 文件自检日志
import { appendFileSync } from 'node:fs'
import { buildV2Payload, renderV2Html } from './v2-star.mjs'

export function mountStar({ ctx, dir, mem, logDir }) {
  const logFile = logDir + '/star-mount.log'
  const log = (m) => { try { appendFileSync(logFile, new Date().toISOString() + ' ' + m + String.fromCharCode(10)) } catch {} }
  log('BOOT mountStar called inject=' + typeof ctx.inject + ' get=' + typeof ctx.get)
  let mounted = false
  const getWs = (c) => {
    const cc = c || ctx
    try { if (typeof cc.get === 'function') { const w = cc.get('webServer'); if (w) return w } } catch (e) { log('get threw ' + e.message) }
    try { if (cc.webServer) return cc.webServer } catch {}
    return null
  }
  const doMount = (ws) => {
    if (mounted || !ws || typeof ws.register !== 'function') return false
    mounted = true
    try {
      const trusted = (req) => {
        const h = String((req && req.headers ? req.headers : {}).host || '').toLowerCase().replace(/:[0-9]+$/, '')
        return !h || h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
      }
      const send = (res, code, body, type) => {
        try {
          if (typeof res.setHeader === 'function') res.setHeader('Content-Type', type || 'text/plain; charset=utf-8')
          // 2026-12-06 修看板数字旧：禁止浏览器/网关缓存页面与数据，每次都拿最新快照。
          if (typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
          if (typeof res.setHeader === 'function') res.setHeader('Pragma', 'no-cache')
          if (typeof res.writeHead === 'function') res.writeHead(code)
          if (typeof res.end === 'function') res.end(body)
        } catch (e) { log('send err ' + e.message) }
      }
      ws.register({ kind: 'exact', path: '/dsh-memory/v2/star', handler: async (req, res) => {
        log('HIT /star')
        if (!trusted(req)) return send(res, 403, 'forbidden')
        return send(res, 200, renderV2Html(buildV2Payload({ dir, mem }), dir), 'text/html; charset=utf-8')
      }})
      ws.register({ kind: 'exact', path: '/dsh-memory/v2/star/data', handler: async (req, res) => {
        if (!trusted(req)) return send(res, 403, '{}', 'application/json; charset=utf-8')
        return send(res, 200, JSON.stringify(buildV2Payload({ dir, mem })), 'application/json; charset=utf-8')
      }})
      log('MOUNTED OK')
    } catch (e) { log('MOUNT ERR ' + (e && e.stack || e.message)) }
    return true
  }
  // 路1：立即
  if (doMount(getWs(ctx))) return
  // 路2：cordis inject，用回调给的子 ctx（原插件验证过的模式）
  try { if (typeof ctx.inject === 'function') ctx.inject(['webServer'], (c) => { log('inject fired'); doMount(getWs(c || ctx)) }) } catch (e) { log('inject err ' + e.message) }
  // 路3：定时轮询兜底
  let n = 0
  const timer = setInterval(() => { n++; if (doMount(getWs(ctx)) || n >= 60) { clearInterval(timer); if (n >= 60 && !mounted) log('POLL GIVE UP') } }, 500)
  if (timer.unref) timer.unref()
}
