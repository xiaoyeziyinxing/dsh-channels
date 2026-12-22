// v2-star.mjs — dsh-memory-v2 专属星图：数据快照 + 页面渲染
// 关键层只给条数、内容替换为占位，绝不进星图。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { MOOD_KINDS } from './v2-mood-auto.mjs'
import { findMoodContext, enrichMoodContexts } from './v2-mood-context.mjs'

const __dir = dirname(fileURLToPath(import.meta.url))
function template() {
  return readFileSync(join(__dir, 'v2-star.template.html'), 'utf8')
}

export function buildV2Payload({ dir = '', mem = null } = {}) {
  const layers = {}, counts = {}
  for (const dom of ['emotional', 'work']) {
    layers[dom] = {}; counts[dom] = {}
    for (const tier of ['shallow', 'surface', 'deep', 'short', 'long', 'key']) {
      const rows = (mem && mem.list) ? mem.list(dom, tier, 5000) : []
      counts[dom][tier] = rows.length
      if (tier === 'key') {
        layers[dom][tier] = rows.map((r) => ({
          id: r.id, createdAt: r.createdAt, importance: r.importance,
          text: '（加密保存 · 用时才取 · 内容不进星图）', encrypted: true,
        }))
      } else {
        layers[dom][tier] = rows.map((r) => ({
          id: r.id, text: r.text, createdAt: r.createdAt,
          mood: r.mood || '', importance: r.importance,
          keywords: r.keywords || [], source: r.source || '',
        }))
      }
    }
  }
  // 2026-12-06 修：原来 recentMoods(500) 硬截断，mood.jsonl 已 634 条却只显示 500；这里传大数取全量，徽标按 mood 数组实际长度显示真实总数。
  const mood = (mem && mem.recentMoods) ? mem.recentMoods(100000) : []
  // 2026-12-22：当前情绪卡的「原因/心里在想」跟设置页心情卡共用同一份逻辑。
  const moodContext = findMoodContext(mood.length ? mood[0] : null)
  // 2026-12-22：历史心情只存了情绪+时间戳。星图点节点要看「原因/心里想法」，
  // 这里按时间戳给近 7 天缺字段的补上（只读一次记忆文件，内存里填）。
  enrichMoodContexts(mood)
  // 2026-12-19：带上词表里全部情绪词，星图把「还没出现过的」也列出来（0 次）
  return { generated: new Date().toLocaleString('zh-CN'), dir: String(dir || ''), layers, counts, mood, moodKinds: MOOD_KINDS, moodContext }
}

export function renderV2Html(payload, dirEsc = '') {
  const data = JSON.stringify(payload).replace(/</g, '\\u003c')
  return template().replace('__DATA__', () => data)
                   .replace('__DIR__', () => String(dirEsc || '').replace(/\\/g, '\\\\'))
}
