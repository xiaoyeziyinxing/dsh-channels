/**
 * owner-mood.js —— 主人的情绪分析 + 独立记忆（2026-12-22）
 *
 * 主人明确要求：分析他的情绪并记忆，绝不和紫轩自己的心情混——
 * 以前 auto-turn 把「用户·『原文』→ 情绪」混进 mood.jsonl，导致第七层分不清谁的情绪。
 *
 * 设计：
 *   · 独立文件 owner-mood.jsonl（memory-v2 下），与紫轩的 mood.jsonl 完全分开；
 *   · 判定只认主人发言（QQ 桥主人私聊/主人相关会话触发），source=owner-mood；
 *   · 词表独立（主人的情绪更直白：累/烦/开心/生气…，不是紫轩的傲娇/嘴硬）；
 *   · 不双写紫轩的 currentEmotion——两边永不串。
 * 编码约定：不使用逻辑与/或运算符（&& / || / ??），一律 if 分支或三元。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh');
const OWNER_FILE = path.join(DSH_HOME, 'memory-v2', 'owner-mood.jsonl');

/** 主人情绪词表：更直白，强度按词自带。 */
const OWNER_MOODS = [
  { mood: '开心', base: 0.65, src: '开心|高兴|太好了|好耶|哈哈+|笑死|舒服|爽|美滋滋|不错|顺利|搞定了|成了' },
  { mood: '疲惫', base: 0.60, src: '累|累死|累瘫|困|困死|想睡|熬夜|通宵|没精神|忙死了|忙|加班|撑不住' },
  { mood: '烦躁', base: 0.65, src: '烦|烦死|烦人|气死|火大|恼火|讨厌|什么玩意|离谱|无语|服了|崩溃|受不了' },
  { mood: '生气', base: 0.75, src: '生气|愤怒|混蛋|过分|太过分|气死我了|忍不了' },
  { mood: '难过', base: 0.65, src: '难过|伤心|想哭|难受|心疼|失落|沮丧|郁闷|压抑' },
  { mood: '焦虑', base: 0.60, src: '焦虑|紧张|慌|担心|不安|发愁|怕|压力|赶不上|来不及' },
  { mood: '无奈', base: 0.45, src: '算了|随便|无所谓|唉|叹气|没办法|随缘|又不行|还是没|一直没' },
  { mood: '满足', base: 0.55, src: '搞定|修好了|跑通|成功|稳了|没问题|舒服了|踏实|值了' },
  { mood: '期待', base: 0.50, src: '期待|等不及|盼着|想看|快点|坐等|什么时候出' },
  { mood: '平静', base: 0.25, src: '嗯|好|行|哦|平静|没事|还好' },
  { mood: '感激', base: 0.50, src: '谢谢|感谢|多谢|辛苦了|麻烦你了' },
  { mood: '惦记', base: 0.45, src: '想你|想你了|在吗|干嘛呢|吃饭没|睡了吗|早点睡' },
  { mood: '疑惑', base: 0.45, src: '为什么|咋|怎么|什么意思|搞不懂|不明白|奇怪' },
  { mood: '自豪', base: 0.55, src: '厉害|牛|强|真行|靠谱|做得好|漂亮' },
];

const NEG_PRE = /(不|别|莫|未|没|无|非|毫不|并不|并不|一点也不|没什么)\s*$/;

/** 从主人发言提取情绪：返回 {mood,intensity,hit} 或 null。 */
export function extractOwnerMood(text) {
  const body = String(text === undefined || text === null ? '' : text).trim();
  if (body === '') return null;
  // 太长的不判（粘贴材料/日志不是情绪表达）
  if (body.length > 200) return null;
  let best = null;
  for (const g of OWNER_MOODS) {
    const re = new RegExp(g.src, 'g');
    let m;
    while ((m = re.exec(body)) !== null) {
      if (m[0] === '') { re.lastIndex++; continue; }
      const i = m.index;
      const pre = body.slice(Math.max(0, i - 4), i);
      if (NEG_PRE.test(pre) === true) continue;  // 「不烦」「没累」不算
      const score = Math.round(g.base * 100) / 100;
      if (!best || score > best.intensity || (score === best.intensity && i < best._i)) {
        best = { mood: g.mood, intensity: score, hit: m[0], _i: i };
      }
      break;
    }
  }
  if (!best) return null;
  delete best._i;
  return best;
}

/** 主人情绪写进记忆系统：domain=work（主人的事），tier=surface，绝不进 emotional。 */
async function rememberOwnerMoodInMemory(entry) {
  try {
    const mod = await import('./memory-v2/v2.mjs');
    const inst = mod.createV2Memory({ dir: path.join(DSH_HOME, 'memory-v2') });
    const text = '【主人的情绪】' + String(entry.mood) + '（强度 ' + entry.intensity + '）'
      + (entry.text ? '——当时说「' + String(entry.text).slice(0, 30) + '」' : '');
    // 2026-12-22 防重：同文本已存在就不再写（回填脚本跑多次曾造成 394 条重复）。
    const sf = path.join(path.join(DSH_HOME, 'memory-v2'), 'work', 'surface.jsonl');
    if (fs.existsSync(sf)) {
      const dup = fs.readFileSync(sf, 'utf8').split(/\r?\n/).filter(Boolean).some((l) => {
        try { const o = JSON.parse(l); return o.source === 'owner-mood' && String(o.text || '') === text; } catch (e) { return false; }
      });
      if (dup === true) return;
    }
    await Promise.resolve(inst.write({ domain: 'work', tier: 'surface', text, source: 'owner-mood', importance: 0.6 }));
  } catch (e) { /* 记忆写失败不影响主流程 */ }
}

function readRows() {
  try {
    if (!fs.existsSync(OWNER_FILE)) return [];
    return fs.readFileSync(OWNER_FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}

/** 记一条主人情绪。text 只留很短的触发片段（≤40字），不算对话记录。 */
export function recordOwnerMood({ mood, intensity, text, cause, thought } = {}) {
  if (!mood || String(mood).trim() === '') return { ok: false, why: 'no-mood' };
  const at = Date.now();
  // 节流：同一情绪 10 分钟内不重复记
  const rows = readRows();
  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  if (last && String(last.mood) === String(mood) && at - (Number(last.createdAt) || 0) < 10 * 60 * 1000) {
    return { ok: true, dedup: true };
  }
  const entry = {
    id: 'om-' + at.toString(36),
    mood: String(mood).trim().slice(0, 24),
    intensity: Math.max(0.1, Math.min(0.95, Number(intensity) || 0.5)),
    text: String(text || '').slice(0, 40),
    cause: String(cause || '').slice(0, 120),
    thought: String(thought || '').slice(0, 120),
    source: 'owner-mood',
    createdAt: at,
  };
  try {
    fs.mkdirSync(path.dirname(OWNER_FILE), { recursive: true });
    fs.appendFileSync(OWNER_FILE, JSON.stringify(entry) + '\n', 'utf8');
    // 2026-12-22：同步写进记忆系统（work/surface，source=owner-mood）——
    // 主人的情绪也是要记住的事，星图/召回都要看得到。绝不进 emotional 域（那是紫轩自己的）。
    rememberOwnerMoodInMemory(entry).catch(() => {});
    return { ok: true, entry };
  } catch (e) { return { ok: false, why: String(e && e.message ? e.message : e).slice(0, 80) }; }
}

/** 最近一条主人情绪。 */
export function currentOwnerMood() {
  const rows = readRows();
  return rows.length > 0 ? rows[rows.length - 1] : null;
}

/** 最近 N 条（新→旧）。 */
export function recentOwnerMoods(n) {
  const rows = readRows();
  const k = Number(n) > 0 ? Number(n) : 10;
  return rows.slice(-k).reverse();
}

/** 情绪分布统计（近 N 天，默认 7）。 */
export function ownerMoodDist(days) {
  const cut = Date.now() - (Number(days) > 0 ? Number(days) : 7) * 24 * 3600 * 1000;
  const rows = readRows().filter((r) => (Number(r.createdAt) || 0) >= cut);
  const c = {};
  for (const r of rows) c[r.mood] = (c[r.mood] || 0) + 1;
  return { total: rows.length, dist: c };
}

export default { extractOwnerMood, recordOwnerMood, currentOwnerMood, recentOwnerMoods, ownerMoodDist };
