/**
 * v2-mood-context.mjs —— 给定一条心情（情绪+时间戳），按时间戳关联到当时那条记忆，
 * 拆出面板要显示的两栏：原因（触发的事）和心里在想（当时的念头）。
 *
 * 第七层情感记忆只存情绪本身（心情、强度、时间戳）；原因/想法不写进情感记忆，
 * 靠时间戳去别的层里找当时那条记忆。设置页心情卡和星图「当前情绪」卡共用这一份，
 * 以后改这块只改这里。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** 原因来源分类：对话 / 视频 / 日记 / 其它 */
export function moodCauseKind(source) {
  const src = String(source || '')
  if (/douyin|bili|video|视频|ds-share|watch/i.test(src)) return '视频'
  if (/diary/i.test(src)) return '日记'
  if (/channels-link|session\/event|session\/assistant|dialogue|qq|私聊/i.test(src)) return '对话'
  return '其它'
}

/** 按时间戳找当前心情产生前后最近的记忆，返回 { cause, thought, kind, source, at } */
export function findMoodContext(mood, options = {}) {
  try {
    // 她自己产生的心情自带原因/想法，直接用，不用再去关联对话记忆。
    const msrc = String(mood && mood.source || '')
    if (msrc === 'self-mood' && (mood.cause || mood.thought)) {
      return {
        cause: String(mood.cause || '').slice(0, 120),
        thought: String(mood.thought || '').slice(0, 120),
        at: Number(mood.createdAt || mood.updatedAt) || 0,
        tier: 'self', source: 'self-mood', kind: '自己',
      }
    }
    const at = Number(mood && (mood.createdAt || mood.updatedAt)) || 0
    if (!at) return null
    const dshHome = options.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const eDir = path.join(dshHome, 'memory-v2', 'emotional')
    const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : 30 * 60 * 1000
    const tierFiles = ['shallow.jsonl', 'surface.jsonl', 'deep.jsonl', 'short.jsonl', 'long.jsonl']
    const cands = []
    for (const fn of tierFiles) {
      const fp = path.join(eDir, fn)
      if (!fs.existsSync(fp)) continue
      for (const ln of fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean)) {
        try {
          const o = JSON.parse(ln)
          const t = Number(o.createdAt) || 0
          if (!t || Math.abs(t - at) > windowMs) continue
          const src = String(o.source || '')
          if (/session\/event|dispatch|auto-turn/.test(src)) continue
          const txt = String(o.text || '').trim()
          if (txt.length < 4) continue
          cands.push({ at: t, text: txt, tier: fn.replace('.jsonl', ''), source: src })
        } catch {}
      }
    }
    cands.sort((x, y) => Math.abs(x.at - at) - Math.abs(y.at - at))
    if (!cands.length) return null
    const hit = cands[0]
    const clean = hit.text.replace(/\s+/g, ' ').trim()
    const sentences = clean.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean)
    const cause = (sentences[0] || clean).slice(0, 60)
    // 想法要跟原因不同：优先带第一人称/感受词的句子，其次换一句，都没有就留空（别重复）。
    let thought = ''
    const feel = sentences.find((s) => /我|心里|觉得|想|感觉|其实|还是|反正|挺|蛮|倒/.test(s))
    if (feel && feel !== cause) thought = feel
    else if (sentences[1] && sentences[1] !== cause) thought = sentences[1]
    thought = thought.slice(0, 60)
    return { cause, thought, at: hit.at, tier: hit.tier, source: hit.source, kind: moodCauseKind(hit.source) }
  } catch { return null }
}

export default { findMoodContext, moodCauseKind }
