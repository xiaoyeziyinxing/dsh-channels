/**
 * games.mjs —— 紫轩的小游戏大厅（2026-12-26）
 *
 * 为什么不装 dsh-fish：那是另一套「从空白成长」的养成人格，和紫轩的记忆/情绪/QQ桥是两套体系。
 * 这里把 dsh-fish 已有的游戏能力（象棋、五子棋、石头剪刀布、二十一点、珍珠转盘）做成
 * dsh-channels 自己的工具，人格和记忆还是紫轩，战绩落进 channels-state/games.json。
 * 状态按「单局会话」存，支持多设备扩展（每台设备一个 deviceId，局内不冲突）。
 *
 * 编码约定：不用 && / || / ??。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readChannels } from './store.js';

const STATE_DIR = path.join(os.homedir(), '.dsh', 'surfcore', 'channels-state');
const STATE_FILE = path.join(STATE_DIR, 'games.json');
const LOG_FILE = path.join(STATE_DIR, 'game-log.jsonl');

function appendLog(entry) {
  try {
    entry.at = Date.now();
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n', 'utf8');
  } catch {}
}
export function gameLog(limit) {
  try {
    const n = Number(limit) > 0 ? Number(limit) : 50;
    const lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
    return { ok: true, entries: lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) };
  } catch { return { ok: true, entries: [] }; }
}
const GAMES = ['五子棋', '中国象棋', '石头剪刀布', '二十一点', '珍珠转盘', '棋局'];
const XQ_INIT = [
  '车马象士将士象马车', '.........', '.炮.....炮.', '卒.卒.卒.卒.卒',
  '.........', '.........', '兵.兵.兵.兵.兵', '.炮.....炮.', '.........', '车马象士将士象马车'
];

function readState() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (j && typeof j === 'object') return j;
  } catch {}
  return { sessions: {}, scores: { win: 0, lose: 0, draw: 0 }, updatedAt: 0 };
}
function writeState(s) {
  s.updatedAt = Date.now();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}
function score(s, who) {
  if (who === '我赢') s.scores.win += 1;
  else if (who === '你赢') s.scores.lose += 1;
  else s.scores.draw += 1;
}
function rand(n) { return Math.floor(Math.random() * n); }
function pick(arr) { return arr[rand(arr.length)]; }

/* ───────── 五子棋 ───────── */
function newGomoku() {
  return { kind: '五子棋', board: Array.from({ length: 15 }, () => Array(15).fill('.')), turn: '你', winner: '', moves: 0 };
}
function gomokuWin(g, r, c, side) {
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const d of dirs) {
    let n = 1;
    for (const s of [1, -1]) {
      let rr = r + d[0] * s;
      let cc = c + d[1] * s;
      while (rr >= 0 && rr < 15 && cc >= 0 && cc < 15 && g.board[rr][cc] === side) { n += 1; rr += d[0] * s; cc += d[1] * s; }
    }
    if (n >= 5) return true;
  }
  return false;
}
function gomokuMove(g, r, c, side) {
  if (r < 0 || r > 14 || c < 0 || c > 14) return { ok: false, error: '坐标要在 0~14 之间' };
  if (g.board[r][c] !== '.') return { ok: false, error: '那个位置已经有子了' };
  g.board[r][c] = side;
  g.moves += 1;
  if (gomokuWin(g, r, c, side)) { g.winner = side === '我' ? '我赢' : '你赢'; return { ok: true }; }
  if (g.moves >= 225) { g.winner = '平局'; return { ok: true }; }
  g.turn = side === '我' ? '你' : '我';
  return { ok: true };
}
function gomokuAi(g) {
  // 先找自己能连五，再堵对方连五，再挑靠近已有棋子的点
  const cand = [];
  for (let r = 0; r < 15; r += 1) {
    for (let c = 0; c < 15; c += 1) {
      if (g.board[r][c] !== '.') continue;
      let near = 0;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr >= 0 && rr < 15 && cc >= 0 && cc < 15 && g.board[rr][cc] !== '.') near += 1;
        }
      }
      cand.push({ r, c, near });
    }
  }
  if (cand.length === 0) return null;
  for (const side of ['我', '你']) {
    const other = side === '我' ? '你' : '我';
    for (const p of cand) {
      g.board[p.r][p.c] = side;
      const w = gomokuWin(g, p.r, p.c, side);
      g.board[p.r][p.c] = '.';
      if (w) return { r: p.r, c: p.c };
    }
  }
  cand.sort((a, b) => b.near - a.near);
  const top = cand.slice(0, Math.min(8, cand.length));
  return pick(top);
}
function gomokuText(g) {
  let out = '   ';
  for (let c = 0; c < 15; c += 1) out += String(c % 10);
  out += '\n';
  for (let r = 0; r < 15; r += 1) {
    out += String(r).padStart(2, ' ') + ' ';
    for (let c = 0; c < 15; c += 1) {
      const v = g.board[r][c];
      out += v === '我' ? '●' : (v === '你' ? '○' : '·');
    }
    out += '\n';
  }
  return out;
}

/* ───────── 中国象棋（简化：合法走子 + 将军 + 吃子，不强制应将判负） ───────── */
const XQ_NAME = { '车': '车', '马': '马', '象': '象', '相': '象', '士': '士', '仕': '士', '将': '将', '帅': '将', '炮': '炮', '卒': '卒', '兵': '卒' };
function newXiangqi() {
  const mine = ['车', '马', '相', '仕', '帅', '仕', '相', '马', '车'];
  const yours = ['车', '马', '象', '士', '将', '士', '象', '马', '车'];
  const b = Array.from({ length: 10 }, () => Array(9).fill(null));
  for (let c = 0; c < 9; c += 1) {
    b[0][c] = { ch: yours[c], side: '你', type: XQ_NAME[yours[c]] };
    b[9][c] = { ch: mine[c], side: '我', type: XQ_NAME[mine[c]] };
  }
  b[2][1] = { ch: '炮', side: '你', type: '炮' };
  b[2][7] = { ch: '炮', side: '你', type: '炮' };
  b[7][1] = { ch: '炮', side: '我', type: '炮' };
  b[7][7] = { ch: '炮', side: '我', type: '炮' };
  for (let c = 0; c < 9; c += 2) {
    b[3][c] = { ch: '卒', side: '你', type: '卒' };
    b[6][c] = { ch: '兵', side: '我', type: '兵' };
  }
  return { kind: '中国象棋', board: b, turn: '你', winner: '', moves: 0 };
}
function xqInside(r, c) { return r >= 0 && r < 10 && c >= 0 && c < 9; }
function xqPalace(side, r, c) {
  if (side === '我') return r >= 7 && r <= 9 && c >= 3 && c <= 5;
  return r >= 0 && r <= 2 && c >= 3 && c <= 5;
}
function xqLegal(g, r0, c0, r1, c1) {
  const p = g.board[r0][c0];
  if (!p || !xqInside(r1, c1)) return false;
  if (r0 === r1 && c0 === c1) return false;
  const t = g.board[r1][c1];
  if (t && t.side === p.side) return false;
  const dr = r1 - r0;
  const dc = c1 - c0;
  const adr = Math.abs(dr);
  const adc = Math.abs(dc);
  const straight = (adr === 0 || adc === 0);
  const between = (ra, ca, rb, cb) => {
    let n = 0;
    const sr = ra === rb ? 0 : (rb > ra ? 1 : -1);
    const sc = ca === cb ? 0 : (cb > ca ? 1 : -1);
    let rr = ra + sr;
    let cc = ca + sc;
    while (rr !== rb || cc !== cb) {
      if (g.board[rr][cc]) n += 1;
      rr += sr; cc += sc;
    }
    return n;
  };
  if (p.type === '车') return straight && between(r0, c0, r1, c1) === 0;
  if (p.type === '炮') {
    if (straight) {
      const n = between(r0, c0, r1, c1);
      if (t) return n === 1;
      return n === 0;
    }
    return false;
  }
  if (p.type === '马') {
    if (!((adr === 2 && adc === 1) || (adr === 1 && adc === 2))) return false;
    const legR = adr === 2 ? r0 + dr / 2 : r0;
    const legC = adc === 2 ? c0 + dc / 2 : c0;
    return !g.board[legR][legC];
  }
  if (p.type === '象') {
    if (adr !== 2 || adc !== 2) return false;
    const mid = g.board[r0 + dr / 2][c0 + dc / 2];
    if (mid) return false;
    if (p.side === '我' && r1 < 5) return false;
    if (p.side === '你' && r1 > 4) return false;
    return true;
  }
  if (p.type === '士') return adr === 1 && adc === 1 && xqPalace(p.side, r1, c1);
  if (p.type === '将') {
    if (!xqPalace(p.side, r1, c1)) return false;
    return (adr + adc) === 1;
  }
  if (p.type === '兵') {
    const forward = p.side === '我' ? -1 : 1;
    if (dr === forward && dc === 0) return true;
    const crossed = p.side === '我' ? r0 <= 4 : r0 >= 5;
    if (crossed && dr === 0 && Math.abs(dc) === 1) return true;
    return false;
  }
  return false;
}
function xqKingSeen(g, side) {
  let kr = -1, kc = -1;
  for (let r = 0; r < 10; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const p = g.board[r][c];
      if (p && p.type === '将' && p.side === side) { kr = r; kc = c; }
    }
  }
  if (kr < 0) return true;
  const other = side === '我' ? '你' : '我';
  for (let r = 0; r < 10; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const p = g.board[r][c];
      if (p && p.side === other && xqLegal(g, r, c, kr, kc)) return true;
    }
  }
  return false;
}
function xqMove(g, r0, c0, r1, c1, side) {
  if (g.turn !== side) return { ok: false, error: '还没轮到你' };
  const p = g.board[r0][c0];
  if (!p || p.side !== side) return { ok: false, error: '那里不是你的子' };
  if (!xqLegal(g, r0, c0, r1, c1)) return { ok: false, error: '这步不合规矩' };
  const old = g.board[r1][c1];
  g.board[r1][c1] = p;
  g.board[r0][c0] = null;
  g.moves += 1;
  if (xqKingSeen(g, side === '我' ? '你' : '我')) {
    // 应将检查：若自己仍被将军，判对方赢（简化判负）
    if (xqKingSeen(g, side)) {
      g.winner = side === '我' ? '你赢' : '我赢';
      return { ok: true, captured: old ? old.ch : '' };
    }
  }
  g.turn = side === '我' ? '你' : '我';
  return { ok: true, captured: old ? old.ch : '' };
}
function xqAi(g) {
  const moves = [];
  for (let r0 = 0; r0 < 10; r0 += 1) {
    for (let c0 = 0; c0 < 9; c0 += 1) {
      const p = g.board[r0][c0];
      if (!p || p.side !== '我') continue;
      for (let r1 = 0; r1 < 10; r1 += 1) {
        for (let c1 = 0; c1 < 9; c1 += 1) {
          if (!xqLegal(g, r0, c0, r1, c1)) continue;
          const t = g.board[r1][c1];
          const oldR = g.board[r0][c0];
          g.board[r1][c1] = oldR;
          g.board[r0][c0] = null;
          const danger = xqKingSeen(g, '我');
          g.board[r0][c0] = oldR;
          g.board[r1][c1] = t;
          if (danger) continue;
          const val = (t ? 10 : 0) + rand(4);
          moves.push({ r0, c0, r1, c1, val });
        }
      }
    }
  }
  if (moves.length === 0) return null;
  moves.sort((a, b) => b.val - a.val);
  return pick(moves.slice(0, Math.min(5, moves.length)));
}
function xqText(g) {
  let out = '  ';
  for (let c = 0; c < 9; c += 1) out += c + ' ';
  out += '\n';
  for (let r = 0; r < 10; r += 1) {
    out += String(r).padStart(2, ' ') + ' ';
    for (let c = 0; c < 9; c += 1) {
      const p = g.board[r][c];
      out += p ? (p.side === '我' ? '[' + p.ch + ']' : ' ' + p.ch + ' ') : ' · ';
    }
    out += '\n';
  }
  return out + '（方括号是我的棋子，你走「起行 列 到行 列」）';
}

/* ───────── 简单游戏 ───────── */
const RPS = ['石头', '剪刀', '布'];
function rpsResolve(you, me) {
  if (you === me) return '平局';
  if ((you === '石头' && me === '剪刀') || (you === '剪刀' && me === '布') || (you === '布' && me === '石头')) return '你赢';
  return '我赢';
}
function newDeck() {
  const d = [];
  const suits = ['♠', '♥', '♦', '♣'];
  const vals = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  for (const s of suits) for (const v of vals) d.push({ s, v });
  for (let i = d.length - 1; i > 0; i -= 1) { const j = rand(i + 1); const t = d[i]; d[i] = d[j]; d[j] = t; }
  return d;
}
function bjScore(cards) {
  let n = 0;
  let ace = 0;
  for (const c of cards) {
    if (c.v === 'A') { n += 11; ace += 1; }
    else if (['J', 'Q', 'K'].includes(c.v)) n += 10;
    else n += Number(c.v);
  }
  while (n > 21 && ace > 0) { n -= 10; ace -= 1; }
  return n;
}
function bjText(cards) { return cards.map((c) => c.s + c.v).join(' '); }
const PEARLS = [
  { name: '小珍珠', w: 45, pts: 1 }, { name: '贝母片', w: 25, pts: 3 },
  { name: '月光珠', w: 15, pts: 8 }, { name: '星砂珠', w: 10, pts: 15 },
  { name: '鲸泪珠', w: 5, pts: 30 }
];
function pearlSpin() {
  const total = PEARLS.reduce((a, b) => a + b.w, 0);
  let x = Math.random() * total;
  for (const p of PEARLS) { x -= p.w; if (x <= 0) return p; }
  return PEARLS[0];
}

/* ───────── 统一入口 ───────── */
function gamesEnabled() {
  try {
    const cfg = readChannels();
    const gc = cfg ? cfg.games : null;
    return gc ? (gc.enabled !== false) : true;
  } catch { return true; }
}
export function gameList() {
  const s = readState();
  return { ok: true, games: GAMES, scores: s.scores, active: Object.keys(s.sessions) };
}
function gamePlayInner({ game = '', action = '', you = '', r0 = -1, c0 = -1, r1 = -1, c1 = -1 } = {}) {
  const s = readState();
  const g = String(game || '').trim();
  const a = String(action || '').trim();
  if (g === '' && a === '战绩') return { ok: true, scores: s.scores, active: Object.keys(s.sessions) };
  if (!GAMES.includes(g)) return { ok: false, error: '没有这个游戏：' + g + '（可选 ' + GAMES.join('/') + '）' };
  const sid = g;
  if (a === '开局' || !s.sessions[sid]) {
    if (g === '五子棋') s.sessions[sid] = newGomoku();
    else if (g === '中国象棋') s.sessions[sid] = newXiangqi();
    else if (g === '石头剪刀布') s.sessions[sid] = { kind: g, round: 0, last: '' };
    else if (g === '二十一点') {
      const d = newDeck();
      const me = [d.pop(), d.pop()];
      const player = [d.pop(), d.pop()];
      s.sessions[sid] = { kind: g, deck: d, me, player, state: '进行中' };
    } else if (g === '珍珠转盘') s.sessions[sid] = { kind: g, pearls: 0, spins: 0 };
    writeState(s);
    const txt = gameText(s.sessions[sid]);
    return { ok: true, text: '开局啦～\n' + txt };
  }
  const st = s.sessions[sid];
  let res = { ok: true };
  if (g === '五子棋') {
    if (st.winner) { delete s.sessions[sid]; writeState(s); return { ok: true, text: '这局已经结束（' + st.winner + '），再发「开局」重来。' }; }
    if (a === '悔棋') { delete s.sessions[sid]; writeState(s); return { ok: true, text: '悔棋重开咯。' }; }
    const p = gomokuMove(st, Number(r0), Number(c0), '你');
    if (!p.ok) return p;
    if (st.winner) { score(s, st.winner); delete s.sessions[sid]; writeState(s); return { ok: true, text: '你落在 ' + r0 + ',' + c0 + '\n' + gomokuText(st) + '\n' + st.winner + '！' }; }
    const ai = gomokuAi(st);
    if (ai) {
      gomokuMove(st, ai.r, ai.c, '我');
      if (st.winner) score(s, st.winner);
    }
    const ended = Boolean(st.winner);
    if (ended) delete s.sessions[sid];
    writeState(s);
    return { ok: true, text: '我落在 ' + (ai ? ai.r + ',' + ai.c : '无') + '\n' + gomokuText(st)
      + (ended ? '\n' + st.winner + '！' : '\n轮到你，说「行 列」就行。') };
  }
  if (g === '中国象棋') {
    if (st.winner) { delete s.sessions[sid]; writeState(s); return { ok: true, text: '这局已经结束（' + st.winner + '），再发「开局」重来。' }; }
    if (a === '悔棋') { delete s.sessions[sid]; writeState(s); return { ok: true, text: '重开一局。' }; }
    const p = xqMove(st, Number(r0), Number(c0), Number(r1), Number(c1), '你');
    if (!p.ok) return p;
    const took = p.captured ? '，吃了你一个「' + p.captured + '」' : '';
    if (st.winner) { score(s, st.winner); delete s.sessions[sid]; writeState(s); return { ok: true, text: '我走 ' + r0 + ',' + c0 + '→' + r1 + ',' + c1 + took + '\n' + xqText(st) + '\n' + st.winner + '！' }; }
    const ai = xqAi(st);
    let line = '';
    if (ai) {
      const ap = xqMove(st, ai.r0, ai.c0, ai.r1, ai.c1, '我');
      line = '我走 ' + ai.r0 + ',' + ai.c0 + '→' + ai.r1 + ',' + ai.c1 + (ap.captured ? '，吃了「' + ap.captured + '」' : '');
      if (st.winner) score(s, st.winner);
    }
    const ended = Boolean(st.winner);
    if (ended) delete s.sessions[sid];
    writeState(s);
    return { ok: true, text: line + '\n' + xqText(st) + (ended ? '\n' + st.winner + '！' : '\n轮到你。') };
  }
  if (g === '石头剪刀布') {
    const choice = String(you || a || '').trim();
    if (!RPS.includes(choice)) return { ok: false, error: '说「石头」「剪刀」或「布」' };
    const me = pick(RPS);
    const who = rpsResolve(choice, me);
    score(s, who);
    st.round += 1;
    st.last = '你' + choice + '，我' + me + ' → ' + who;
    writeState(s);
    return { ok: true, text: st.last + '（战绩 ' + s.scores.win + '胜' + s.scores.lose + '负' + s.scores.draw + '平）' };
  }
  if (g === '二十一点') {
    if (st.state !== '进行中') { delete s.sessions[sid]; writeState(s); return { ok: true, text: '这局结束了，发「二十一点 开局」重来。' }; }
    const act = String(a || you || '要牌').trim();
    if (act === '停牌') {
      while (bjScore(st.me) < 17 && st.deck.length > 0) st.me.push(st.deck.pop());
      const ps = bjScore(st.player);
      const ms = bjScore(st.me);
      const who = ps > 21 ? '我赢' : (ms > 21 || ps > ms ? '你赢' : (ps === ms ? '平局' : '我赢'));
      score(s, who);
      st.state = '结束';
      writeState(s);
      return { ok: true, text: '你的牌 ' + bjText(st.player) + '（' + ps + '）｜我 ' + bjText(st.me) + '（' + ms + '）→ ' + who };
    }
    if (act !== '要牌' && act !== '发牌') return { ok: false, error: '说「要牌」或「停牌」' };
    st.player.push(st.deck.pop());
    const ps = bjScore(st.player);
    if (ps > 21) {
      score(s, '我赢');
      st.state = '结束';
      writeState(s);
      return { ok: true, text: '你爆了！' + bjText(st.player) + '（' + ps + '）→ 我赢' };
    }
    writeState(s);
    return { ok: true, text: '你的牌 ' + bjText(st.player) + '（' + ps + '）｜我明牌 ' + st.me[0].s + st.me[0].v + '。继续「要牌」还是「停牌」？' };
  }
  if (g === '珍珠转盘') {
    const prize = pearlSpin();
    st.pearls += prize.pts;
    st.spins += 1;
    writeState(s);
    return { ok: true, text: '转到了「' + prize.name + '」+' + prize.pts + ' 珍珠，攒了 ' + st.pearls + ' 颗。' };
  }
  return res;
}
function gameText(st) {
  if (st.kind === '五子棋') return gomokuText(st) + '\n你执○，我执●，说「行 列」落子。';
  if (st.kind === '中国象棋') return xqText(st);
  if (st.kind === '二十一点') return '你的牌 ' + bjText(st.player) + '（' + bjScore(st.player) + '）｜我明牌 ' + st.me[0].s + st.me[0].v;
  if (st.kind === '珍珠转盘') return '已攒 ' + st.pearls + ' 颗珍珠，发「转」再抽一次。';
  return '发「石头/剪刀/布」来一局。';
}
function gamePlayLogged(args) {
  const r = gamePlayInner(args ? args : {});
  if (r && r.ok === true && args && args.game) {
    appendLog({ game: String(args.game), action: String(args.action || args.you || (args.r1 !== undefined ? args.r0 + ',' + args.c0 + '→' + args.r1 + ',' + args.c1 : '')), result: String(r.text || '').split('\n').slice(-1)[0].slice(0, 80), scores: readState().scores });
  }
  return r;
}
export { gamePlayLogged as gamePlayRecorded };
export function gamePlay(opt = {}) {
  if (!gamesEnabled()) return { ok: false, code: 'disabled', error: '小游戏开关已关闭（设置页可开）' };
  const r = gamePlayInner(opt ? opt : {});
  if (r && r.ok === true && opt && opt.game) {
    const act = String(opt.action || opt.you || (opt.r1 !== undefined && opt.r1 >= 0 ? opt.r0 + ',' + opt.c0 + '→' + opt.r1 + ',' + opt.c1 : '开局'));
    const lastLine = String(r.text || '').split('\n').filter(Boolean).slice(-1)[0] || '';
    appendLog({ game: String(opt.game), action: act, result: lastLine.slice(0, 80), scores: readState().scores });
  }
  return r;
}
export default { gameList, gamePlay, gameLog };
