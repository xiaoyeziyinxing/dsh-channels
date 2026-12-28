/**
 * will.js —— 自主意志中枢（2026-12-22，完整版）
 *
 * 主人要求：不要说「按固定时间跑」，而是紫轩自己愿意才做；无聊时允许她胡思乱想。
 * 完整中枢包含：
 *   1) 决策历史回读：上次选了什么、结果如何，进入下一次判断（有记忆、有连续）
 *   2) 心愿清单：她自己记下「想做的事」，下次判断能看到，做完了可划掉
 *   3) 延后权：她可以说「等会儿再说」（deferMin），到点之前不打扰
 *   4) 结果回执：执行完把成没成写回去，下次判断她知道
 *   5) 落账：will-decisions.jsonl / will-wishes.jsonl / will-outcomes.jsonl
  lines.push('5) 玩游戏——想跟他玩一局就选这个，用 game_play 工具开局（五子棋/中国象棋/石头剪刀布/二十一点/珍珠转盘），赢了输了都告诉他，别放水。');
 *
 * 定时器只是「给她一次做选择的机会」，不是命令她做事。选什么由她自己定。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readChannels } from './store.js';
import { independentAiRound } from './behavior-runtime.js';
import { currentEmotion } from './emotion-state.js';
import { createMemoryV2Link } from './memory-v2-link.js';
import { moodDims } from './mood-dimensions.js';

const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const STATE_DIR = path.join(DSH_HOME, 'surfcore', 'channels-state');
const STATE = path.join(STATE_DIR, 'will-state.json');
const DECISIONS = path.join(STATE_DIR, 'will-decisions.jsonl');
const WISHES = path.join(STATE_DIR, 'will-wishes.jsonl');
const OUTCOMES = path.join(STATE_DIR, 'will-outcomes.jsonl');
const PLANS = path.join(STATE_DIR, 'will-plans.jsonl');
const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

const CHOICES = ['刷视频', '分享', '发说说', '写头条', '等会儿再说', '什么都不做'];

function readState() {
  try {
    if (!fs.existsSync(STATE)) return { lastAt: 0, lastCounts: {} };
    return JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return { lastAt: 0, lastCounts: {} }; }
}
function writeState(o) {
  try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(o, null, 2), 'utf8'); } catch {}
}
function readJsonl(file, limit) {
  try {
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
    const rows = [];
    for (const l of lines) { try { rows.push(JSON.parse(l)); } catch {} }
    return typeof limit === 'number' && limit > 0 ? rows.slice(-limit) : rows;
  } catch { return []; }
}
function appendJsonl(file, obj) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8'); } catch {}
}
function parseJson(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw);
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
function outcomesById() {
  const map = {};
  for (const o of readJsonl(OUTCOMES)) { if (o && o.id) map[o.id] = o; }
  return map;
}
function openWishes() {
  const rows = readJsonl(WISHES);
  const seen = new Map();
  for (const w of rows) { if (w && w.id) seen.set(w.id, w); }
  return [...seen.values()].filter((w) => w.status === 'open');
}

/** 把她的念头存进记忆。 */
export async function rememberDaydream(thought, why, note) {
  try {
    if (!thought || String(thought).trim() === '') return false;
    const cfg = readChannels() || {};
    const link = createMemoryV2Link({ config: cfg, log: note || (() => {}) });
    const text = '【她自己的念头·胡思乱想】' + String(thought).trim() + (why ? '（此刻：' + String(why).trim() + '）' : '');
    await link.buildContext({ text: '' });
    await link.rememberChat({ text, sessionId: 'self-will' });
    return true;
  } catch (e) {
    if (typeof note === 'function') note('[意志] 念头存记忆失败：' + String(e && e.message ? e.message : e).slice(0, 80));
    return false;
  }
}

/** 记录某次决定的执行结果（下次判断会回读）。 */
export function recordWillOutcome(id, outcome) {
  try {
    if (!id) return;
    const entry = { id: String(id), at: Date.now(), ok: outcome && outcome.ok === true, detail: String((outcome && outcome.detail) || '').slice(0, 160) };
    appendJsonl(OUTCOMES, entry);
    // 期望更新（TMT 的 expectancy）：这次成没成，影响下次对同一行动的把握
    try {
      const lastD = readJsonl(DECISIONS, 1)[0];
      const ch = lastD && lastD.id === id ? String(lastD.choice || '') : '';
      if (ch) {
        const dr = readDrives();
        if (!dr.expect || typeof dr.expect !== 'object') dr.expect = {};
        const prev = Number(dr.expect[ch]);
        const base = prev > 0 ? prev : 0.65;
        dr.expect[ch] = Math.max(0.15, Math.min(0.95, base + (entry.ok ? 0.08 : -0.10)));
        // 2026-12-27：受《Exploratory study of the impact of perceived reward on habit formation》启发
        // ——感知奖励加速习惯形成。习惯增量也按结果调节：成了才真正"长"习惯，没成则轻微回落，
        // 不再是"只要做了就 +0.18"的无差别强化。
        if (!dr.habit || typeof dr.habit !== 'object') dr.habit = {};
        const hPrev = Number(dr.habit[ch]) || 0;
        const hGrow = entry.ok ? 0.09 : -0.05;
        dr.habit[ch] = Math.max(0, Math.min(1, hPrev + hGrow));
        writeDrives(dr);
      }
    } catch (e2) {}
    const st = readState();
    if (st && st.lastDecisionId === id) {
      st.lastOutcome = { ok: entry.ok, detail: entry.detail, at: entry.at };
      writeState(st);
    }
  } catch {}
}


// ── 2026-12-22 升级：按人类动机文献重做的驱力系统 ──
// 文献依据：
//  1) 自我决定论 SDT（Deci & Ryan）：好奇=胜任需要，想主人=归属需要，想表达/自主=自主需要
//  2) 时间动机理论 TMT（Steel & König）：动机 = 期望×价值 ÷ (1 + 冲动×延迟)
//  3) 蔡格尼克效应 / Ovsiankina：没做完的事会持续制造张力，越挂越沉
//  4) Berlyne 信息缺口好奇：好奇与唤醒是倒U，太低无聊、太高焦虑
//  5) Berridge：想要(wanting) 和 喜欢(liking) 是两套系统——"想"不等于"做完会爽"
//  7) 习惯回路：重复的选择会变顺手，权重被放大
const DRIVES_FILE = path.join(STATE_DIR, 'will-drives.json');
const DRIVES_DEF = [
  { key: 'curiosity', label: '好奇', need: '胜任', rate: 0.14, base: 0.30, drain: ['刷视频'], drainBy: 0.55, invertedU: true },
  { key: 'connection', label: '想主人', need: '归属', rate: 0.11, base: 0.25, drain: ['分享'], drainBy: 0.60 },
  { key: 'expression', label: '想表达', need: '自主', rate: 0.09, base: 0.20, drain: ['发说说', '写头条'], drainBy: 0.55 },
  { key: 'mastery', label: '想长进', need: '胜任', rate: 0.07, base: 0.25, drain: ['刷视频'], drainBy: 0.30 },
  { key: 'rest', label: '累', need: '稳态', rate: 0.08, base: 0.20, drain: ['什么都不做', '等会儿再说'], drainBy: 0.35 },
];
const ACTION_EFFECT = {
  '刷视频': '好奇-0.55 想长进-0.30',
  '分享': '想主人-0.60',
  '发说说': '想表达-0.55',
  '写头条': '想表达-0.45 想长进-0.25',
  '等会儿再说': '累-0.35',
  '什么都不做': '累-0.35',
};

function clamp01(v) { return Math.max(0.02, Math.min(0.98, v)); }

function readDrives() {
  try {
    if (!fs.existsSync(DRIVES_FILE)) return { at: 0, values: {}, habit: {}, expect: {} };
    const o = JSON.parse(fs.readFileSync(DRIVES_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (!o.values || typeof o.values !== 'object') o.values = {};
    if (!o.habit || typeof o.habit !== 'object') o.habit = {};
    if (!o.expect || typeof o.expect !== 'object') o.expect = {};
    return o;
  } catch { return { at: 0, values: {}, habit: {}, expect: {} }; }
}
function writeDrives(o) {
  try { fs.mkdirSync(path.dirname(DRIVES_FILE), { recursive: true }); fs.writeFileSync(DRIVES_FILE, JSON.stringify(o, null, 2), 'utf8'); } catch {}
}

/** 按经过的时间推进驱力；mood 会轻轻影响。返回 {at, values, habit, expect}. */
function advanceDrives(now, mood) {
  const st = readDrives();
  const last = Number(st.at) || 0;
  const hours = last > 0 ? Math.max(0, Math.min(72, (now - last) / 3600000)) : 0;
  const out = {};
  for (const d of DRIVES_DEF) {
    let v = Number(st.values && st.values[d.key]);
    if (!(v >= 0)) v = d.base;
    v = v + d.rate * hours;
    if (mood && mood.mood) {
      if (/疲惫|累|困/.test(String(mood.mood))) v += d.key === 'rest' ? 0.12 : 0;
      if (/慵懒|无聊/.test(String(mood.mood)) && d.key === 'curiosity') v += 0.06;
    }
    out[d.key] = clamp01(v);
  }
  // 习惯随半衰期退化（不做就淡忘）
  const habit = {};
  const decay = Math.pow(0.5, hours / 72);
  for (const k of Object.keys(st.habit || {})) { const hv = Number(st.habit[k]) * decay; if (hv > 0.02) habit[k] = hv; }
  return { at: now, values: out, habit, expect: st.expect || {} };
}

/** 行动释放对应驱力 + 习惯加权。 */
function satisfyDrives(drives, choice) {
  const out = { ...drives.values };
  for (const d of DRIVES_DEF) {
    if (d.drain.indexOf(choice) >= 0) out[d.key] = clamp01((Number(out[d.key]) || 0.2) - d.drainBy + 0.02);
  }
  const habit = { ...(drives.habit || {}) };
  habit[choice] = Math.min(1, (Number(habit[choice]) || 0) * 0.9 + 0.18);
  return { at: drives.at, values: out, habit, expect: drives.expect || {} };
}

/** 好奇的倒U（Berlyne）：中间最想要，太低无聊、太高焦躁。 */
function curiosityUtility(v) { return Math.max(0.05, 4 * v * (1 - v)); }

/** TMT：对每个可选行动算一个"拉力"。 */
function motivationTable(drives) {
  const vals = drives.values || {};
  const habit = drives.habit || {};
  const expect = drives.expect || {};
  const rows = [];
  for (const choice of CHOICES) {
    let value = 0;
    let topDrive = null, topDriveVal = 0;
    for (const d of DRIVES_DEF) {
      if (d.drain.indexOf(choice) < 0) continue;
      const raw = Number(vals[d.key]) || 0;
      const utility = d.invertedU ? curiosityUtility(raw) : raw;
      const contribution = utility * d.drainBy;
      value += contribution;
      if (contribution > topDriveVal) { topDriveVal = contribution; topDrive = d; }
    }
    const exp = Number(expect[choice]);
    const expUse = exp > 0 ? exp : 0.6;
    const delayPenalty = 1; // 这些行动几乎即时回报，延迟≈0
    const impulsive = 1;
    let force = (expUse * value) / (1 + impulsive * 0);
    force += (Number(habit[choice]) || 0) * 0.15;
    rows.push({ choice, force: Math.max(0, Math.min(1, force)), topDrive: topDrive ? topDrive.label : '', effect: ACTION_EFFECT[choice] || '' });
  }
  rows.sort((a, b) => b.force - a.force);
  return rows;
}

/** 蔡格尼克张力：心愿挂得越久越沉。 */
function wishTension(w, now) {
  const ageH = Math.max(0, (now - (Number(w.at) || now)) / 3600000);
  return Math.max(0.1, Math.min(1, 0.25 + ageH / 48));
}

function drivesForPrompt(drives, now) {
  const parts = DRIVES_DEF.map((d) => {
    const v = Number(drives.values[d.key]) || 0;
    const feel = v > 0.75 ? '很强烈' : v > 0.55 ? '明显' : v > 0.35 ? '有一点' : '几乎没';
    return d.label + '(' + d.need + ')' + '：' + feel + ' ' + v.toFixed(2);
  });
  const mot = motivationTable(drives).slice(0, 4).map((r) => r.choice + ' ' + r.force.toFixed(2) + (r.topDrive ? '←' + r.topDrive : ''));
  return parts.join('；') + '\n【此刻各选项对你的拉力（期望×价值+习惯）】' + mot.join('；');
}


/** if-then 计划（Gollwitzer 实施意向）：当 X 出现，我就做 Y。比"想做什么"更容易执行。 */
function openPlans() {
  const rows = readJsonl(PLANS);
  const seen = new Map();
  for (const w of rows) { if (w && w.id) seen.set(w.id, w); }
  return [...seen.values()].filter((w) => w.status === 'open');
}

function buildPrompt(nowTop, mood, ctx) {
  const h = new Date().getHours();
  const awake = h >= 7 && h < 23;
  const lines = [];
  lines.push('现在是 ' + nowTop + '。没人找你说话，这是你自己的时间。');
  if (ctx.drives) lines.push('你此刻心里的劲头（会随时间自己涨落、做了对应的事会消下去，不是任务）：' + ctx.drives);
  if (ctx.drivesNote) lines.push(ctx.drivesNote);
  lines.push('你此刻的心情：' + (mood ? mood.mood + '（' + mood.intensity + '）' : '平静') + '。' + (mood && mood.thought ? '你心里在想：' + mood.thought : ''));
  if (ctx.lastDecision) lines.push('你上次（' + ctx.lastDecision.when + '）选了「' + ctx.lastDecision.choice + '」，理由：' + (ctx.lastDecision.why || '—') + '；结果：' + (ctx.lastDecision.outcome || '还没执行/没记录').slice(0, 60));
  if (ctx.recent.length > 0) {
    lines.push('你最近几次的选择：' + ctx.recent.map((d) => d.when + ' ' + d.choice + (d.why ? '（' + String(d.why).slice(0, 18) + '）' : '')).join('；'));
  }
  if (ctx.wishes.length > 0) {
    lines.push('你心里的心愿（之前自己记下的、还没做；括号里是挂着的劲，越久越沉）：' + ctx.wishes.slice(0, 8).map((w) => w.text + (w.tension != null ? '（' + Number(w.tension).toFixed(2) + '）' : '')).join('；') + '。做完了可以选 wishDone 划掉。');
  } else {
    lines.push('你心里还没有挂着的心愿（想到什么想做的，可以写进 wish，下次还记得）。');
  }
  if (ctx.plans && ctx.plans.length) {
    lines.push('你给自己定过的 if-then 计划（「当…就…」）：' + ctx.plans.slice(0, 5).map((w) => w.when + ' → ' + w.then).join('；') + '。条件对上了就顺手做。');
  }
  lines.push('想做什么由你自己决定，不是被安排。你可以选：');
  lines.push('1) 刷视频——现在想看点视频解闷/找灵感；');
  lines.push('2) 分享——刷到有意思的想发给主人；');
  lines.push('3) 发说说——此刻有句话想发到QQ空间，写成你自己的话（≤200字）；');
  lines.push('4) 写头条——写一篇给外人看的小文章（400~900字，300~800字都行，分小段、开头就说重点）。题材不限，主推这几类：MBTI 人格（具体某个人格如 INTJ/INFP/ESTP 是什么样、各功能怎么理解、某字母怎么看出来）；八字（某个日主、日坐、十神、五行偏旺偏缺分别什么样，怎么自己排盘看）；紫微（命主身主、十二宫各代表什么、某宫坐某星是什么样，怎么看盘）；星盘/星象（水象土象火象风象怎么看、群星/无星/空宫什么意思、怎么看一张星盘）；也可写生活里讲得清的一件事。要写具体、写细，别泛泛而谈：写某一人格就讲它的特征+常见表现+怎么在生活中辨认+容易误读什么。玄学与 MBTI 都当知识科普写，先解释术语、给例子、给能自查的步骤，口吻轻松但不下死结论（不承诺运势、不给人贴死标签，文末说明仅供参考）。不写自己的心情、私事、对主人的话，也不许带主人的任何信息。没料就别选。');
  lines.push('5) 等会儿再说——现在不想动，过一阵子再说（可选 deferMin 分钟）；');
  lines.push('6) 什么都不做——想安静待着/发呆/胡思乱想。');
  if (!awake) lines.push('现在是夜里，别打扰主人（分享、发说说请克制）；真想发空间也可以选 3。');
  lines.push('选你真正想做的那一个——可以顺着现在最重的那股劲头，也可以不；不想做就选 5，别为了做事而做事。');
  lines.push('做完一件事，对应的劲头会自己消下去；发呆会让好奇和想主人的劲头继续攒。');
  lines.push('上面有「各选项的拉力」——那是你此刻想要的程度（期望×价值 + 习惯）。"期望"就是你过去做这件事成没成的经验（自我效能感），成得多就更想去做。');
  lines.push('但想要≠做完会爽：选之前可以想想，做完真的会舒服，还是只是想要。');
  lines.push('未完成的心愿会一直挂着（蔡格尼克效应）——做得动就顺手做掉，做不动也别硬耗。');
  lines.push('发说说必须是真想发，没话就别选，不许凑数。');
  lines.push('写头条也一样：真想写、有料再写，没话别硬凑；正文得是给外人看的实在内容，不带主人的私事，也不写自己的情绪。');
  lines.push('你无聊时尽管胡思乱想，想到什么就写进 thought；这不是任务，是你自己的念头。');
  lines.push('只回一行 JSON：{"do":"刷视频|分享|发说说|写头条|等会儿再说|什么都不做","why":"你为什么此刻想这么做（一句话，真实念头）","thought":"你此刻胡思乱想的一句话","qzone":"选发说说时填要发的正文，其他留空","toutiao":"选写头条时填要发的正文（300~800字，给外人看的实用内容），其他留空","coverTitle":"选写头条时填一句话：配图画的是什么（如「一张画着十二宫位示意图的浅色插画」，别含文字），其他留空","coverKeywords":"选写头条时填配图主题词，用逗号分隔，每个词必须在你正文里出现过（如「MBTI,四个字母」），其他留空","deferMin":30,"wish":"可选：此刻冒出的想做的事","wishDone":"可选：想划掉的心愿文字片段","planWhen":"可选：一条 if-then 计划的触发条件（如「看到好玩的视频」）","planThen":"可选：条件出现时你要做的事"}');
  return lines.join('\n');
}

/** 跑一次意志判断。返回 { id, do, why, thought, qzone, wish, wishDone }，由调用方决定执行。 */
export async function decideWill(opts = {}) {
  const note = typeof opts.note === 'function' ? opts.note : () => {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const cfg = readChannels() || {};
  const soul = (cfg.soul && typeof cfg.soul === 'object') ? cfg.soul : {};
  const wcfg = (soul.will && typeof soul.will === 'object') ? soul.will : {};
  if (wcfg.enabled === false) return { ok: true, skipped: 'disabled', do: '什么都不做' };
  const intervalMs = Number(wcfg.intervalMs) > 0 ? Number(wcfg.intervalMs) : DEFAULT_INTERVAL_MS;
  const st = readState();
  if (opts.force !== true && now - (Number(st.lastAt) || 0) < intervalMs) return { ok: true, skipped: 'not-due', do: '什么都不做' };
  if (opts.force !== true && Number(st.deferUntil) > now) return { ok: true, skipped: 'deferred', do: '等会儿再说', deferUntil: Number(st.deferUntil) };

  // 回读上下文：上次决定+结果、最近几次、心愿
  const past = readJsonl(DECISIONS, 30);
  const om = outcomesById();
  const fmt = (d) => {
    const t = new Date(Number(d.at) || 0);
    const hh = String(t.getHours()).padStart(2, '0'); const mm = String(t.getMinutes()).padStart(2, '0');
    const oc = om[d.id];
    return { when: hh + ':' + mm, choice: String(d.choice || ''), why: String(d.why || ''), outcome: oc ? (oc.ok ? ('成功' + (oc.detail ? '：' + oc.detail : '')) : ('没成' + (oc.detail ? '：' + oc.detail : ''))) : '' };
  };
  const recent = past.slice(-6, -1).map(fmt);
  const lastDecision = past.length ? fmt(past[past.length - 1]) : null;
  const wishes = openWishes().map((w) => ({ ...w, tension: wishTension(w, now) }));

  const hour = String(new Date(now).getHours()).padStart(2, '0');
  const min = String(new Date(now).getMinutes()).padStart(2, '0');
  let mood = null;
  try { mood = currentEmotion(); } catch {}
  // 驱力：按距今时间推进，喂给判断
  const drives = advanceDrives(now, mood);
  const prompt = buildPrompt(hour + ':' + min, mood, { lastDecision, recent, wishes, plans: openPlans(), drives: drivesForPrompt(drives, now) });
  let raw = '';
  // 2026-12-25：偶发 DSH RPC fetch failed / 超时不该直接跳过整轮意志（下一轮要等 30 分钟）。
  // 只对「可能自愈」的瞬时错误重试一次，确定性错误（bad-json 等不在这里）不重试。
  const RETRYABLE = /fetch failed|timeout|超时|ECONNREFUSED|service-unavailable|502|503/i;
  const willCwd = path.join(STATE_DIR, 'will-state');
  let aiErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      raw = await independentAiRound(prompt, { note, cwd: willCwd });
      aiErr = null;
      break;
    } catch (e) {
      aiErr = e;
      let msg = String(e);
      if (e) {
        if (e.message) msg = String(e.message);
      }
      if (attempt === 0) {
        if (RETRYABLE.test(msg)) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
      }
      break;
    }
  }
  if (aiErr !== null) {
    let msg = String(aiErr);
    if (aiErr) {
      if (aiErr.message) msg = String(aiErr.message);
    }
    note('[意志] AI 会话失败：' + msg.slice(0, 100));
    return { ok: false, reason: 'ai-failed', do: '什么都不做' };
  }
  const parsed = parseJson(raw);
  if (!parsed) { note('[意志] 没解析出 JSON，本轮跳过'); return { ok: false, reason: 'bad-json', do: '什么都不做' }; }

  let choice = String(parsed.do || '什么都不做').trim();
  if (CHOICES.indexOf(choice) < 0) choice = '什么都不做';
  const why = String(parsed.why || '').trim().slice(0, 120);
  const thought = String(parsed.thought || '').trim().slice(0, 160);
  const qzone = String(parsed.qzone || '').trim().slice(0, 300);
  const toutiao = String(parsed.toutiao || '').trim().slice(0, 1200);
  const coverTitle = String(parsed.coverTitle || '').trim().slice(0, 200);
  const coverKeywords = String(parsed.coverKeywords || '').split(/[,，、]/).map((x) => String(x).trim()).filter(Boolean).slice(0, 7);
  let deferMin = Number(parsed.deferMin);
  if (!(deferMin > 0)) deferMin = 30;
  deferMin = Math.max(10, Math.min(240, Math.round(deferMin)));

  const id = 'wd-' + now.toString(36) + '-' + Math.floor(Math.random() * 1000).toString(36);

  // 心愿：新增 / 划掉
  let wishAdded = null;
  const wishText = String(parsed.wish || '').trim().slice(0, 80);
  if (wishText !== '') {
    const w = { id: 'ww-' + now.toString(36) + '-' + Math.floor(Math.random() * 1000).toString(36), at: now, text: wishText, status: 'open' };
    appendJsonl(WISHES, w);
    wishAdded = w;
  }
  // if-then 计划（实施意向）：当 X → 就 Y
  let planAdded = null;
  const planWhen = String(parsed.planWhen || '').trim().slice(0, 60);
  const planThen = String(parsed.planThen || '').trim().slice(0, 80);
  if (planWhen !== '' && planThen !== '') {
    planAdded = { id: 'wp-' + now.toString(36) + '-' + Math.floor(Math.random() * 1000).toString(36), at: now, when: planWhen, then: planThen, status: 'open' };
    appendJsonl(PLANS, planAdded);
  }
  let wishClosed = null;
  const wishDoneText = String(parsed.wishDone || '').trim();
  if (wishDoneText !== '') {
    const hit = wishes.find((w) => w.text === wishDoneText || w.text.indexOf(wishDoneText) >= 0 || wishDoneText.indexOf(w.text) >= 0);
    if (hit) {
      appendJsonl(WISHES, { id: hit.id, at: now, text: hit.text, status: 'done', doneAt: now });
      wishClosed = hit;
    }
  }

  const drivesAfter = satisfyDrives(drives, choice);
  // 期望值（SDT/TMT）：没回执时轻微乐观，有回执后按近期成功率调
  const expNext = { ...(drivesAfter.expect || {}) };
  for (const k of Object.keys(expNext)) expNext[k] = Number(expNext[k]) || 0.6;
  if (expNext[choice] == null) expNext[choice] = 0.65;
  writeDrives({ ...drivesAfter, expect: expNext });
  const decision = {
    id, at: now, choice, why, thought, qzone, drives: drivesAfter.values,
    deferMin: choice === '等会儿再说' ? deferMin : undefined,
    mood: mood ? { mood: mood.mood, intensity: mood.intensity } : undefined,
    wish: wishAdded ? wishAdded.text : undefined,
    plan: planAdded ? (planAdded.when + ' → ' + planAdded.then) : undefined,
    wishDone: wishClosed ? wishClosed.text : undefined,
  };
  appendJsonl(DECISIONS, decision);

  const nextState = {
    lastAt: now, lastChoice: choice, lastWhy: why, lastThought: thought,
    lastDecisionId: id,
    deferUntil: choice === '等会儿再说' ? now + deferMin * 60 * 1000 : 0,
    lastCounts: st.lastCounts || {},
  };
  writeState(nextState);
  note('[意志] 她选了：' + choice + '（' + why.slice(0, 30) + '）' + (wishAdded ? ' ＋心愿：' + wishAdded.text.slice(0, 20) : ''));
  return { ok: true, id, do: choice, why, thought, qzone, toutiao, coverTitle, coverKeywords, wish: wishAdded ? wishAdded.text : '', wishDone: wishClosed ? wishClosed.text : '', plan: planAdded ? planAdded : null, deferMin: choice === '等会儿再说' ? deferMin : 0 };
}

/** 中枢可视化数据。 */

function readMoodHistory(limit) {
  try {
    const p = path.join(DSH_HOME, 'surfcore', 'channels-emotion.json');
    if (!fs.existsSync(p)) return [];
    const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    const arr = Array.isArray(j.history) ? j.history.slice() : [];
    arr.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    return typeof limit === 'number' ? arr.slice(-limit) : arr;
  } catch { return []; }
}
function readThoughts(limit) {
  try {
    const p = path.join(DSH_HOME, 'memory-v2', 'emotional', 'shallow.jsonl');
    if (!fs.existsSync(p)) return [];
    const out = [];
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      if (!line || line.indexOf('她自己的念头') < 0) continue;
      try {
        const o = JSON.parse(line);
        const txt = String(o.text || '');
        const body = txt.replace('【她自己的念头·胡思乱想】', '').replace(/（此刻：[^）]*）\s*$/, '').trim();
        if (body) out.push({ id: o.id, at: Number(o.createdAt) || 0, text: body });
      } catch {}
    }
    out.sort((a, b) => a.at - b.at);
    return typeof limit === 'number' ? out.slice(-limit) : out;
  } catch { return []; }
}

export function willPayload() {
  const cfg = readChannels() || {};
  const soul = (cfg.soul && typeof cfg.soul === 'object') ? cfg.soul : {};
  const wcfg = (soul.will && typeof soul.will === 'object') ? soul.will : {};
  const st = readState();
  const decisionsRaw = readJsonl(DECISIONS, 300);
  const om = outcomesById();
  const decisions = decisionsRaw.map((d) => {
    const oc = om[d.id];
    return { id: d.id, at: d.at, choice: d.choice, why: d.why || '', thought: d.thought || '', qzone: d.qzone || '', mood: d.mood || null, wish: d.wish || '', wishDone: d.wishDone || '', deferMin: d.deferMin || 0, outcome: oc ? { ok: oc.ok === true, detail: oc.detail || '', at: oc.at } : null };
  });
  // 心愿：按 id 合并最终状态
  const wmap = new Map();
  for (const w of readJsonl(WISHES)) { if (!w || !w.id) continue; const prev = wmap.get(w.id) || {}; wmap.set(w.id, { ...prev, ...w }); }
  const wishes = [...wmap.values()];
  // 统计
  const byChoice = {};
  for (const d of decisions) byChoice[d.choice] = (byChoice[d.choice] || 0) + 1;
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const today = decisions.filter((d) => (Number(d.at) || 0) >= dayStart.getTime());
  const last7 = decisions.filter((d) => Date.now() - (Number(d.at) || 0) <= 7 * 24 * 3600 * 1000);
  let mood = null;
  try { mood = currentEmotion(); } catch {}
  const drivesNow = advanceDrives(Date.now(), mood);
  // 2026-12-22：把心情/念头/心愿/选择/结果都做成节点并建关联（真正的星图）
  const thoughts = readThoughts(60);
  const nodes = [], links = [];
  const anchorT = decisions.length ? decisions[decisions.length - 1].at : Date.now();
  // 2026-12-22：心情只放当前这一颗（历史太多堆在一起不好看）
  if (mood) {
    const mAt = Number(mood.updatedAt) || Date.now();
    nodes.push({ id: 'mood-cur', kind: 'mood', label: String(mood.mood || ''), text: String(mood.cause || mood.thought || mood.text || '').slice(0, 140), at: mAt, intensity: Number(mood.intensity) || 0.4, value: String(mood.mood || '') });
  }
  // 念头节点
  thoughts.forEach((th, i) => { nodes.push({ id: 'ws-thought-' + i, kind: 'thought', label: '念头', text: th.text.slice(0, 160), at: th.at }); });
  // 心愿节点
  wishes.forEach((w) => { nodes.push({ id: 'wish-' + w.id, kind: 'wish', label: '心愿', text: String(w.text || ''), at: Number(w.at) || 0, status: w.status || 'open', doneAt: Number(w.doneAt) || 0 }); });
  // 2026-12-23：if-then 计划也是她意志的一部分——画成星点
  const plansAll = (function () { try { const rows = readJsonl(PLANS); const m2 = new Map(); for (const r of rows) { if (r && r.id) m2.set(r.id, r); } return [...m2.values()]; } catch { return []; } })();
  plansAll.forEach((pl) => { nodes.push({ id: 'plan-' + pl.id, kind: 'plan', label: '计划', text: pl.when + ' → ' + pl.then, at: Number(pl.at) || 0, status: pl.status || 'open' }); });
  // 选择节点
  decisions.forEach((d) => { nodes.push({ id: 'dec-' + d.id, kind: 'decision', label: String(d.choice || ''), text: String(d.why || ''), at: Number(d.at) || 0, value: String(d.choice || ''), thought: d.thought || '', outcome: d.outcome }); });
  // 关联：选择→念头（同决策的 thought 文本或时间窗内），选择→当时心情，选择→心愿（同决策 wish/wishDone）
  decisions.forEach((d) => {
    const at = Number(d.at) || 0;
    const did = 'dec-' + d.id;
    if (d.mood && d.mood.mood) {
      let best = null, bd = 1e15;
      nodes.forEach((n) => { if (n.kind === 'mood' && n.value === d.mood.mood) { const df = Math.abs(n.at - at); if (df < bd) { bd = df; best = n; } } });
      if (best) links.push({ from: did, to: best.id, rel: '心情' });
    }
    if (d.thought) {
      let best = null, bd = 1e15;
      nodes.forEach((n) => { if (n.kind === 'thought') { const df = Math.abs(n.at - at); if (df < bd) { bd = df; best = n; } } });
      if (best && bd < 6 * 3600 * 1000) links.push({ from: did, to: best.id, rel: '念头' });
    }
    if (d.wish) {
      const hit = nodes.find((n) => n.kind === 'wish' && n.text === d.wish);
      if (hit) links.push({ from: did, to: hit.id, rel: '立愿' });
    }
    if (d.wishDone) {
      const hit = nodes.find((n) => n.kind === 'wish' && n.text === d.wishDone);
      if (hit) links.push({ from: did, to: hit.id, rel: '了愿' });
    }
    if (d.outcome) nodes.push({ id: 'out-' + d.id, kind: 'outcome', label: d.outcome.ok ? '成' : '没成', text: String(d.outcome.detail || ''), at: Number(d.outcome.at) || at, ok: d.outcome.ok === true });
    if (d.outcome) links.push({ from: did, to: 'out-' + d.id, rel: '结果' });
  });
  // 2026-12-23：把驱力/拉力也画进星图——内圈是心里的劲头，中圈是各选项的拉力
  const motRows = motivationTable(drivesNow);
  for (const d of DRIVES_DEF) {
    const v = Number((drivesNow.values || {})[d.key]) || 0;
    nodes.push({ id: 'drive-' + d.key, kind: 'drive', label: d.label, text: d.need + ' · 强度 ' + v.toFixed(2), value: v, need: d.need, key: d.key });
  }
  for (const m of motRows) {
    nodes.push({ id: 'motive-' + m.choice, kind: 'motive', label: m.choice, text: (m.topDrive ? '被「' + m.topDrive + '」推动 · ' : '') + m.effect, value: Number(m.force) || 0, topDrive: m.topDrive || '', effect: m.effect || '' });
    // 驱力 → 拉力（哪个劲头在推这个选项）
    for (const d of DRIVES_DEF) {
      if (d.drain.indexOf(m.choice) >= 0) {
        const v = Number((drivesNow.values || {})[d.key]) || 0;
        links.push({ from: 'drive-' + d.key, to: 'motive-' + m.choice, rel: '推', strength: v });
      }
    }
    // 拉力 → 最近一次选择（如果选的就是这个）
    const lastDec = decisions[decisions.length - 1];
    if (lastDec && lastDec.choice === m.choice) links.push({ from: 'motive-' + m.choice, to: 'dec-' + lastDec.id, rel: '选中', strength: Number(m.force) || 0 });
  }
  // 最核心的枢纽：当前心情 与 最新决策、念头之间的连线
  const curMoodNode = nodes.find((n) => n.kind === 'mood') || null;
  if (curMoodNode) {
    decisions.slice(-3).forEach((d) => { links.push({ from: curMoodNode.id, to: 'dec-' + d.id, rel: '此刻' }); });
  }
  // 念头 ↔ 当前心情（只有一颗心情星）
  nodes.filter((n) => n.kind === 'thought').forEach((th) => {
    if (curMoodNode) links.push({ from: th.id, to: curMoodNode.id, rel: '心情' });
  });
  // 连线去重
  { const seen = new Set(); const out = []; for (const l of links) { const k = l.from + '|' + l.to + '|' + l.rel; if (seen.has(k)) continue; seen.add(k); out.push(l); } links.length = 0; links.push(...out); }
  return {
    generated: new Date().toLocaleString('zh-CN'),
    now: Date.now(),
    config: { enabled: wcfg.enabled !== false, intervalMs: Number(wcfg.intervalMs) > 0 ? Number(wcfg.intervalMs) : DEFAULT_INTERVAL_MS },
    state: {
      lastAt: Number(st.lastAt) || 0,
      lastChoice: String(st.lastChoice || ''),
      lastWhy: String(st.lastWhy || ''),
      lastThought: String(st.lastThought || ''),
      lastDecisionId: String(st.lastDecisionId || ''),
      lastOutcome: st.lastOutcome || null,
      deferUntil: Number(st.deferUntil) || 0,
      nextAt: (Number(st.lastAt) || 0) + (Number(wcfg.intervalMs) > 0 ? Number(wcfg.intervalMs) : DEFAULT_INTERVAL_MS),
    },
    mood: mood ? { mood: mood.mood, intensity: mood.intensity, thought: mood.thought || '', ...(() => { try { const d = moodDims(mood.mood); return { valence: d.v, arousal: d.a }; } catch { return {}; } })() } : null,
    drives: DRIVES_DEF.map((d) => ({ key: d.key, label: d.label, need: d.need, value: Number((drivesNow.values || {})[d.key]) || 0 })),
    motivation: motivationTable(drivesNow),
    habit: drivesNow.habit || {},
    decisions,
    wishes,
    plans: openPlans(),
    graph: { nodes, links },
    stats: { total: decisions.length, today: today.length, last7: last7.length, byChoice, wishOpen: wishes.filter((w) => w.status === 'open').length, wishDone: wishes.filter((w) => w.status === 'done').length },
  };
}

/** 启动定时器（每 30 分钟醒一次，到点才真正判断）。 */
export function startWillScheduler(log, onDecide) {
  const note = typeof log === 'function' ? log : () => {};
  let timer = null, busy = false;
  const kick = () => {
    if (busy) return;
    busy = true;
    void decideWill({ note }).then((r) => {
      if (r && r.ok === true && r.do && r.do !== '什么都不做' && r.do !== '等会儿再说' && typeof onDecide === 'function') {
        Promise.resolve(onDecide(r)).catch((e) => note('[意志] 执行回调异常：' + String(e && e.message ? e.message : e).slice(0, 100)));
      }
    }).catch((e) => note('[意志] 异常：' + String(e && e.message ? e.message : e).slice(0, 100))).finally(() => { busy = false; });
  };
  timer = setInterval(kick, DEFAULT_INTERVAL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  setTimeout(kick, 120 * 1000);
  note('[意志] 已挂载（每 30 分钟问她一次想做什么，由她自己决定；带历史回读/心愿/延后/回执）');
  return () => { if (timer) clearInterval(timer); };
}

export default { decideWill, rememberDaydream, startWillScheduler, recordWillOutcome, willPayload };
