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
    // 2026-12-23：自动注入的机械文本不当「心里想法」——否则会把劲头表/提示词当感受显示。
    const NOISE = /心里的劲头|这是你此刻的情绪|此刻心情|各选项的拉力|记忆关联（自动召回|推开|当前拉力|已注册|最近几次的选择|你最近几次|选择分布|心愿清单|中枢概况|if-then 计划|当…就…|你给自己定过|未完成的心愿|这是你此刻|上面有|想做什么由你自己决定|不是被安排|选项|你自己决定|判断它能不能/;
    // 2026-12-23：心情自带 text（即她自己那句话）时，直接从中拆两栏，不依赖旁边单句记忆，
    // 否则「好嘛，我家紫轩最可爱啦」这种单句只能出原因、心里想法永远是空的。
    const ownText = String(mood && mood.text || '').replace(/<\/?think[^>]*>/gi, '').replace(/\s+/g, ' ').trim();
    if (ownText !== '') {
      const cleaned = ownText.replace(/\[(?:meme|face|sticker|img|draw|收藏表情|mface):[^\]]+\]/g, '').replace(/\s+/g, ' ').trim();
      const parts = cleaned.split(/[。！？!?]/).map((s) => s.trim()).filter((s) => s.length > 1);
      let cause = '', thought = '';
      if (parts.length >= 2) {
        // 最后一句常是她心里那句（傲娇/嘴硬/感叹）；前面作原因
        cause = parts.slice(0, -1).join('。').slice(0, 120);
        thought = parts[parts.length - 1].slice(0, 120);
      } else if (parts.length === 1) {
        cause = parts[0].slice(0, 120);
        // 原因与想法不同：从当时记忆里再找一句作为心里想法
        try {
          const at0 = Number(mood && (mood.createdAt || mood.updatedAt)) || 0;
          const eDir0 = path.join(options.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'memory-v2', 'emotional');
          const c0 = [];
          for (const fn of ['shallow.jsonl', 'surface.jsonl', 'deep.jsonl', 'short.jsonl', 'long.jsonl']) {
            const fp0 = path.join(eDir0, fn);
            if (!fs.existsSync(fp0)) continue;
            for (const ln0 of fs.readFileSync(fp0, 'utf8').split(/\r?\n/).filter(Boolean)) {
              const o0 = JSON.parse(ln0);
              const t0 = Number(o0.createdAt) || 0;
              if (!t0 || Math.abs(t0 - at0) > 30 * 60 * 1000) continue;
              const s0 = String(o0.text || '').replace(/\s+/g, ' ').trim();
              if (s0.length < 4 || s0 === cause) continue;
              c0.push({ at: t0, text: s0, source: String(o0.source || '') });
            }
          }
          c0.sort((x, y) => Math.abs(x.at - at0) - Math.abs(y.at - at0));
          const near = c0[0];
          if (near) {
            const ns = near.text.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean);
            const cleanNs = ns.filter((s) => !NOISE.test(s) && s !== cause);
            const feel = cleanNs.find((s) => /我|心里|觉得|想|感觉|其实|还是|反正|挺|蛮|倒|哼|别/.test(s));
            thought = (feel ? feel : (cleanNs[0] || '')).slice(0, 120);
          }
        } catch {}
      }
      if (cause || thought) {
        return { cause, thought, at: Number(mood.createdAt || mood.updatedAt) || 0, tier: 'self', source: String(mood.source || 'channels-emotion'), kind: '自己' };
      }
    }
    const at = Number(mood && (mood.createdAt || mood.updatedAt)) || 0
    if (!at) return null
    const dshHome = options.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const eDir = path.join(dshHome, 'memory-v2', 'emotional')
    const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : 30 * 60 * 1000
    // 2026-12-23：自动注入的机械文本不当「心里想法」——否则会把劲头表/提示词当感受显示。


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
    const clean = hit.text.replace(/<\/?think[^>]*>/gi, '').replace(/<\/?analysis[^>]*>/gi, '').replace(/\s+/g, ' ').trim()
    const sentences = clean.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean)
    const cause = (sentences[0] || clean).slice(0, 60)
    // 想法要跟原因不同：优先带第一人称/感受词的句子，其次换一句，都没有就留空（别重复）。
    let thought = ''
    const feel = sentences.find((s) => !NOISE.test(s) && /我|心里|觉得|想|感觉|其实|还是|反正|挺|蛮|倒/.test(s))
    if (feel && feel !== cause) thought = feel
    else if (sentences[1] && sentences[1] !== cause) thought = sentences[1]
    thought = thought.slice(0, 60)
    return { cause, thought, at: hit.at, tier: hit.tier, source: hit.source, kind: moodCauseKind(hit.source) }
  } catch { return null }
}

/**
 * 批量给「只有 text、没有 cause/thought」的历史心情补上原因/想法（按时间戳关联当时记忆）。
 * 只处理近 N 天（默认 7 天）且缺字段的；记忆文件只读一次，避免逐条重读。
 */
export function enrichMoodContexts(moods, options = {}) {
  try {
    const list = Array.isArray(moods) ? moods : []
    const days = Number(options.days) > 0 ? Number(options.days) : 7
    const cut = Date.now() - days * 24 * 3600 * 1000
    const todo = list.filter((m) => m && (Number(m.createdAt) || 0) >= cut && !m.cause)
    if (!todo.length) return 0
    const dshHome = options.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const eDir = path.join(dshHome, 'memory-v2', 'emotional')
    const tierFiles = ['shallow.jsonl', 'surface.jsonl', 'deep.jsonl', 'short.jsonl', 'long.jsonl']
    const cands = []
    for (const fn of tierFiles) {
      const fp = path.join(eDir, fn)
      if (!fs.existsSync(fp)) continue
      for (const ln of fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean)) {
        try {
          const o = JSON.parse(ln)
          const at = Number(o.createdAt) || 0
          if (!at) continue
          const src = String(o.source || '')
          if (/session\/event|dispatch|auto-turn/.test(src)) continue
          const txt = String(o.text || '').trim()
          if (txt.length < 4) continue
          cands.push({ at, text: txt, source: src })
        } catch {}
      }
    }
    if (!cands.length) return 0
    cands.sort((a2, b2) => a2.at - b2.at)
    const windowMs = 30 * 60 * 1000
    let n = 0
    // 二分找最近的候选（cands 已按 at 升序）
    for (const mo of todo) {
      const at = Number(mo.createdAt) || 0
      let lo = 0, hi = cands.length - 1
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cands[mid].at < at) lo = mid + 1; else hi = mid }
      let best = null, bd = Infinity
      for (const idx of [lo - 1, lo, lo + 1]) {
        const c = cands[idx]
        if (!c) continue
        const d = Math.abs(c.at - at)
        if (d < bd) { bd = d; best = c }
      }
      if (!best || bd > windowMs) continue
      // 剥掉思考标签残留（</think:xxx> 之类会混进记忆文本）
      const clean = best.text.replace(/<\/?think[^>]*>/gi, '').replace(/<\/?analysis[^>]*>/gi, '').replace(/\s+/g, ' ').trim()
      const sentences = clean.split(/[。！？!?]/).map((s) => s.trim()).filter(Boolean)
      const cause = (sentences[0] || clean).slice(0, 60)
      let thought = ''
      const feel = sentences.find((s) => /我|心里|觉得|想|感觉|其实|还是|反正|挺|蛮|倒/.test(s))
      if (feel && feel !== cause) thought = feel
      else if (sentences[1] && sentences[1] !== cause) thought = sentences[1]
      mo.cause = cause
      mo.thought = thought.slice(0, 60)
      mo.causeKind = moodCauseKind(best.source)
      n++
    }
    return n
  } catch { return 0 }
}

export default { findMoodContext, moodCauseKind, enrichMoodContexts }
