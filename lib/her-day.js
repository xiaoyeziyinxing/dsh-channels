/**
 * her-day.js —— 「她的今天」摘要（2026-12-27）。
 *
 * 问题：QQ 对话 prompt 里只有主人相关上下文（记忆召回、人设、时间），她自主生活的
 * 记录（意志决策、游玩、刷视频感想）从不进 prompt → 她聊天只围绕主人的问题答，
 * 不会主动聊自己的日常。
 *
 * 修法：拼最近 24h 她自主做的事（意志决策最近 3 条、游玩最近 2 条、刷片感想最近 1 条），
 * 作为一段「她的今天」注进 QQ 对话 prompt（挂在 personaLine 之后），并加一条行为提示：
 * 「聊天里自然提一句自己的日常，别每次都等主人先问」。
 *
 * 编码约定：不用 && / || / ??。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CS = path.join(process.env.DSH_HOME ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh'), 'surfcore', 'channels-state');

function readLines(file, n) {
  try {
    const lines = fs.readFileSync(path.join(CS, file), 'utf8').split('\n').filter(Boolean);
    return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function fmtAt(at) {
  const d = new Date(Number(at) || Date.now());
  const now = Date.now();
  if (now - (Number(at) || 0) > 26 * 3600e3) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/** 拼「她的今天」摘要行；最近 24h 没有自主活动时返回空串。 */
export function buildHerDayLine() {
  const parts = [];
  // 1) 意志决策（她自己拿的主意）
  const dec = readLines('will-decisions.jsonl', 6)
    .map((j) => ({ at: j.at, do: j.choice || j.do || '', why: String(j.why || '').slice(0, 40) }))
    .filter((x) => x.do && fmtAt(x.at) !== '');
  if (dec.length) {
    parts.push('你今天自己做的事：' + dec.map((x) => fmtAt(x.at) + ' ' + x.do).join('、') + '。');
    const lastWhy = dec[dec.length - 1];
    if (lastWhy && lastWhy.why) parts.push('最近一次的想法：' + lastWhy.why + '。');
  }
  // 2) 游玩（游戏日志，排除纯开局）
  const games = readLines('game-log.jsonl', 10)
    .filter((j) => fmtAt(j.at) !== '' && j.action !== '开局')
    .slice(-2);
  for (const e of games) parts.push('你玩了' + e.game + '：' + String(e.result || '').slice(0, 50) + '。');
  // 3) 刷视频感想（douyin-watch 最近的 thought）
  const watch = readLines('douyin-watch.jsonl', 5)
    .map((j) => ({ at: j.at, thought: String(j.thought || j.say || '').slice(0, 50) }))
    .filter((x) => x.thought && fmtAt(x.at) !== '')
    .slice(-1);
  if (watch.length) parts.push('你刷视频后的感想：' + watch[0].thought + '。');
  if (parts.length === 0) return '';
  return '【她的今天·最近24小时】' + parts.join(' ') + '\n（这些是你今天真实做的事，聊天里自然提一句自己的日常——不是每次都要提，想起来说一句就好；别写成汇报腔。）';
}
export default { buildHerDayLine };
