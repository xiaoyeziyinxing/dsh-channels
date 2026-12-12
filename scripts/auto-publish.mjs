/**
 * 自我迭代自动发布（2026-12-12）。
 * 改完 channel 插件后：密钥扫描 → git add → git commit → git push（公开仓库）。
 *
 * 安全闸：公开仓库，发布前扫所有待提交文件，发现真密钥就拒绝推并打印文件名。
 * 用法：node scripts/auto-publish.mjs "改动说明"
 * 编码约定：不使用 && / || / ??；不用模板串里的反引号拼接敏感信息。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import os from 'node:os'

const REPO = path.resolve(path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''))))
const REMOTE = process.env.DSH_CHANNELS_REMOTE || 'origin'
const BRANCH = process.env.DSH_CHANNELS_BRANCH || 'master'
const msg = String(process.argv[2] || '').trim() || ('auto: channel 自我迭代 ' + new Date().toISOString())

const env = { ...process.env }
if (!env.HOME) env.HOME = os.homedir()
if (!env.USERPROFILE) env.USERPROFILE = os.homedir()

function git(args) {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', env }).trim()
}

// 只扫「本次改动 + 已跟踪」文件里的真密钥模式（占位符 sk-abc... 不算）。
const PATTERNS = [
  /ghp_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /sk-(?!abcdefghijklmnopqrstuvwxyz)[A-Za-z0-9]{32,}/,
  /accessToken\s*[:=]\s*['"][A-Za-z0-9]{24,}['"]/,
  /cookie\s*[:=]\s*['"][A-Za-z0-9_]{40,}['"]/,
  /Bearer\s+[A-Za-z0-9._-]{30,}/,
]
function scanSecrets(files) {
  const bad = []
  for (const f of files) {
    const p = path.join(REPO, f)
    if (!fs.existsSync(p)) continue
    let t = ''
    try { t = fs.readFileSync(p, 'utf8') } catch (e) { continue }
    for (const re of PATTERNS) {
      if (re.test(t)) { bad.push(f + ' (' + String(re).slice(0, 24) + ')'); break }
    }
  }
  return bad
}

try {
  // 确认 remote 存在
  const remotes = git(['remote'])
  if (remotes.indexOf(REMOTE) < 0) {
    console.log('NO_REMOTE: 请先 git remote add ' + REMOTE + ' <仓库地址>')
    process.exit(2)
  }
  // 待提交文件（含未跟踪）
  git(['add', '-A'])
  const staged = git(['diff', '--cached', '--name-only']).split('\n').filter((s) => s !== '')
  if (staged.length === 0) { console.log('NOTHING_TO_COMMIT'); process.exit(0) }
  // 安全闸
  const bad = scanSecrets(staged)
  if (bad.length > 0) {
    git(['reset'])
    console.log('SECRET_BLOCKED: 以下文件含疑似真密钥，已撤销暂存，拒绝推送：')
    for (const b of bad) console.log('  ' + b)
    process.exit(3)
  }
  // 提交 + 推送
  git(['commit', '-m', msg])
  git(['push', REMOTE, BRANCH])
  console.log('PUBLISHED: ' + staged.length + ' 文件 → ' + REMOTE + '/' + BRANCH)
} catch (error) {
  console.log('PUBLISH_FAILED: ' + String(error && error.message ? error.message : error).slice(0, 300))
  process.exit(1)
}
