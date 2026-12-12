/**
 * 外界信息采集（2026-12-12）：给自省引擎装"眼睛看外面"。
 *
 * 三个源（全部只读，绝不把外界内容直接当"自己要什么"）：
 *   1. GitHub：gh CLI 查自己仓库的 open issues（别人的反馈/报错）；
 *   2. 搜索：Node https 抓公开搜索结果页，追踪 DSH/相关插件新动向；
 *   3. 社交反馈：本地 B站 hour 文件里的别人评论（别人对紫轩说的话）。
 *
 * 红线：外界内容只作为"反省线索"，进 self-reflect 的痛点池，
 *       不直接生成派发任务；派活仍走内部安全闸 + 主人可见的审计。
 * 编码约定：不使用 && / || / ??。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import https from 'node:https'
import { execFileSync } from 'node:child_process'

const HOME = os.homedir()
const DS_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh')
const REPO = 'xiaoyeziyinxing/dsh-channels'
const BILI_HOUR = [path.join(DS_HOME, 'surfcore', 'channels-state', 'bili-hour.json'),
  path.join(DS_HOME, 'surfcore', 'state', 'bili-hour.json')]
const GH_ENV = { ...process.env, HOME: HOME, USERPROFILE: HOME }
if (!GH_ENV.DSH_HOME) GH_ENV.DSH_HOME = DS_HOME

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { return fallback }
}

/** 源1：GitHub open issues（别人的反馈）。 */
function githubIssues(log) {
  const out = []
  try {
    const raw = execFileSync('gh', ['issue', 'list', '-R', REPO, '--state', 'open', '--limit', '3', '--json', 'title'],
      { encoding: 'utf8', env: GH_ENV, timeout: 12000 })
    const items = JSON.parse(raw)
    for (const it of items) {
      const t = String(it.title || '').trim()
      if (t) out.push('GitHub反馈：' + t.slice(0, 70))
    }
  } catch (e) { /* gh 不可用/无网络：跳过，不影响自省 */ }
  return out
}

/** 源2：只读抓一个公开搜索页，提取标题片段（追踪 DSH 插件生态变化）。 */
function parseTitles(body) {
  const titles = [...String(body).matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)]
    .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, ' ').trim())
    .filter((s) => s.length > 4 && !/Object moved|here/i.test(s)).slice(0, 2);
  return titles.map((t) => '外界动向：' + t.slice(0, 70));
}

function webSignal(log, query) {
  return new Promise((resolve) => {
    const u = 'https://www.bing.com/search?q=' + encodeURIComponent(query || 'DeepSeek Harness 插件 dsh 更新');
    const req = https.get(u, { timeout: 8000, headers: { 'user-agent': 'Mozilla/5.0 dsh-self-reflect/1.0' } }, (res) => {
      // 跟随 3xx 重定向（Bing 会先回 Object moved）
      const code = Number(res.statusCode || 0);
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        try {
          const r2 = https.get(res.headers.location, { timeout: 8000, headers: { 'user-agent': 'Mozilla/5.0' } }, (res2) => {
            let b2 = '';
            res2.on('data', (c) => { b2 += c; if (b2.length > 200000) res2.destroy(); });
            res2.on('end', () => { try { resolve(parseTitles(b2)); } catch (e) { resolve([]); } });
          });
          r2.on('timeout', () => { r2.destroy(); resolve([]); });
          r2.on('error', () => resolve([]));
        } catch (e) { resolve([]); }
        return;
      }
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 200000) res.destroy() })
      res.on('end', () => {
        try {
          resolve(parseTitles(body))
        } catch (e) { resolve([]) }
      })
    })
    req.on('timeout', () => { req.destroy(); resolve([]) })
    req.on('error', () => { resolve([]) })
  })
}

/** 源3：本地社交反馈——B站 hour 文件里的别人评论。 */
function socialFeedback() {
  const out = []
  for (const f of BILI_HOUR) {
    if (!fs.existsSync(f)) continue
    const j = readJson(f, {})
    const comments = j && Array.isArray(j.comments) ? j.comments : []
    for (const c of comments.slice(-5)) {
      const t = String(c.text || c.content || c.body || '').trim()
      if (t === '' || t.length > 120) continue
      out.push('社交反馈：' + t.slice(0, 70))
      if (out.length >= 2) return out
    }
  }
  return out
}

/** 汇总外界信号（只读，失败静默降级）。 */
export async function collectOutsideSignals(options) {
  const o = options ? options : {}
  const log = typeof o.log === 'function' ? o.log : () => {}
  const wantWeb = o.web !== false
  const signals = []
  signals.push(...githubIssues(log))
  signals.push(...socialFeedback())
  if (wantWeb) {
    try { signals.push(...(await webSignal(log, o.query))) } catch (e) { /* 忽略 */ }
  }
  // 敏感过滤：外界内容带密钥样式的直接丢掉，绝不进痛点池
  const BAD = /(ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|cookie[:=]|token[:=])/i
  return signals.filter((s) => !BAD.test(s)).slice(0, 6)
}

export default { collectOutsideSignals };
