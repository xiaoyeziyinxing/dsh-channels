/**
 * 自省引擎（2026-12-12）：紫轩的"知道自己要什么"闭环。
 *
 * 循环：定时回看日志+记忆 → 提取痛点信号 → 去重攒成惦记 → 惦记够了自动派活改自己 → 留痕。
 *
 * 硬护栏（不可关闭，防止改歪的自己在线上跑）：
 *   1. 只从「日志/记忆」读痛点，不凭空造任务；
 *   2. 同一痛点 20 分钟只记一次（去重）；一轮最多派 1 个自我修复活；
 *   3. 派给 dispatch 服务走正常任务链（它自带备份/测试/回报）；
 *   4. 只改 channel 插件目录内的代码，绝不碰凭据/配置密钥/安全闸文件；
 *   5. 每次动作写审计账本 autonomy-ledger.jsonl，可追溯可回滚；
 *   6. 开关 channels.json 的 autonomy.enabled（默认 false，主人开）。
 *
 * 编码约定：不使用逻辑与/或运算符（&& / || / ??）。
 */
import { collectVideoSignals } from './video-signals.js';
import { collectOutsideSignals } from './outside-signals.js';
import { literatureSearch, rememberLit } from './literature.js';
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { inQuietHours, normalizeProactive, proactiveDefaults } from './qq-proactive.js';
import { readChannels } from './store.js';

const HOME = os.homedir()
const DS_HOME = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(HOME, '.dsh')
const CH_FILE = path.join(DS_HOME, 'surfcore', 'channels.json')
const LIB_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, ''))
const PLUGIN_ROOT = path.resolve(LIB_DIR, '..')
const LEDGER = path.join(DS_HOME, 'surfcore', 'channels-state', 'autonomy-ledger.jsonl')
// 2026-12-18：看视频学到的东西写进学习账本（只攒不派活）；用它做去重，避免每轮重复记同一条。
const LEARN_FILE = path.join(DS_HOME, 'surfcore', 'channels-state', 'video-learning.jsonl')
// 2026-12-22：派活回执——读任务表 recent 核对上次派的活成没成。
const TASKS_FILE = path.join(DS_HOME, 'surfcore', 'channels-state', 'dispatch-tasks.json')
const LOGFILE = path.join(DS_HOME, 'logs', 'dsh-channels.log')
// 信息源扩展（2026-12-12）：惦记文件（soul-goal 用的）、心境层
const GOALS_FILE = path.join(DS_HOME, 'soul', 'goals.jsonl')
const MEMORY_MOOD = path.join(DS_HOME, 'memory-v2', 'mood.jsonl')
// 2026-12-22：文献学习——主人授权紫轩自行查文献做自我迭代。
const LIT_STATE = path.join(DS_HOME, 'surfcore', 'channels-state', 'lit-state.json')
const LIT_TOPICS = [
  'self-determination theory intrinsic motivation autonomy',
  'mood-congruent memory retrieval emotional bias',
  'emotional appraisal theory component process model',
  'implementation intentions goal striving if-then',
  'habit formation cue routine reward',
  'episodic memory consolidation sleep emotional salience',
  'affective computing dialogue emotion recognition',
  'large language model agent memory architecture',
  'curiosity information gap exploratory behavior',
  'prosocial behavior gratitude well-being',
]
function litNextTopic() {
  try {
    const st = readJson(LIT_STATE, {})
    const last = Number(st.lastAt) || 0
    // 每天最多一次、间隔至少 6 小时
    if (last > 0 && Date.now() - last < 6 * 3600 * 1000) return null
    const idx = (Number(st.index) || 0) % LIT_TOPICS.length
    return { topic: LIT_TOPICS[idx], nextIndex: idx + 1 }
  } catch (e) { return null }
}
function litMark(item, nextIndex) {
  try {
    fs.mkdirSync(path.dirname(LIT_STATE), { recursive: true })
    fs.writeFileSync(LIT_STATE, JSON.stringify({ lastAt: Date.now(), lastTitle: item ? item.title : '', index: nextIndex, url: item ? item.url : '' }, null, 1), 'utf8')
  } catch (e) {}
}

// 痛点信号：反复报错、记不住、被主人抱怨。命中这些才可能变成惦记。
// 2026-12-14：「标记识别：未识别（按聊天发）」是正常日志——主人普通聊天没带派发标记就按聊天回，
// 不是故障，已从痛点池移除；真正的失败信号是下面的「标记已识别但派发失败/rejected」。
// 2026-12-14：**心境记录不是故障**。之前把「无奈（还是没反应呀）」这类心情当痛点派了活，
// 还把技术汇报直接发到主人 QQ。心境/情绪只当线索，永不进痛点池。
const MOOD_NOT_PAIN = /心境|心情|情绪|mood|emotion|feeling/i;
const PAIN = [
  /轮次异常|轮次失败|resume failed|Unknown agent|session\/prompt failed/,
  /派发口径[\s\S]{0,40}失败|rejected/,
  /会话映射写盘失败|绑定会话已失效/,
  /记忆写入失败|情绪联动失败/,
  // 2026-12-18：502 收紧为 HTTP 状态码边界，避免匹配 tick#5020 这类心跳编号。
  /语音合成失败|fetch failed|HTTP\s*502|status[=: ]+502\b|gateway\/502/,
];
// 安全闸：任务文本碰这些词就不派（护栏4）。
const FORBIDDEN = /token|accessToken|cookie|password|secret|凭据|密钥|credential|\.credentials|安全闸|guard|SESSION_DENIED|删除全部|rm -rf|format c:/i;
const DEUP_MS = 20 * 60 * 1000;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { return fallback }
}
function readCfg() { return readJson(CH_FILE, {}) }
function autonomyCfg() {
  const c = readCfg()
  const a = (c && c.autonomy && typeof c.autonomy === 'object') ? c.autonomy : {}
  return a
}
function ledger(entry) {
  try {
    fs.mkdirSync(path.dirname(LEDGER), { recursive: true })
    fs.appendFileSync(LEDGER, JSON.stringify({ at: Date.now(), ...entry }) + '\n', 'utf8')
  } catch (e) { /* 审计写失败不影响主流程 */ }
}

/**
 * 2026-12-22：派活回执闭环。
 * 从账本找最近「已派但没核对」的 taskId，去任务表 recent 里查结果，
 * 查到就补一条 verified 账本（成/败），让自我迭代知道那一枪中没中。
 */
function verifyDispatches(log) {
  const results = []
  try {
    let rows = [];
    try { rows = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean) } catch (e) {}
    const pending = rows.filter((r) => r.action === 'dispatched' && r.taskId && r.verified !== true).slice(-5)
    if (pending.length === 0) return 0
    let table = { recent: [] }
    try { table = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { return 0 }
    const recent = Array.isArray(table.recent) ? table.recent : []
    const running = Array.isArray(table.tasks) ? table.tasks : []
    let n = 0
    for (const p of pending) {
      const hit = recent.find((x) => String(x.taskId) === String(p.taskId))
      if (hit) {
        ledger({ action: 'verified', taskId: p.taskId, painKey: p.painKey, ok: hit.ok === true, reason: String(hit.reason || ''), summary: String(hit.summary || '').slice(0, 120) })
        results.push({ taskId: p.taskId, ok: hit.ok === true, reason: String(hit.reason || ''), summary: String(hit.summary || '') })
        p.verified = true
        n += 1
      } else if (running.some((x) => String(x.taskId) === String(p.taskId))) {
        continue
      } else {
        // 任务表已无此 taskId 且 recent 没记录：可能超时被清，记一次 unverified，别永远挂着。
        ledger({ action: 'verified', taskId: p.taskId, painKey: p.painKey, ok: false, reason: '任务表无记录（可能超时/未落地）' })
        p.verified = true
        n += 1
        results.push({ taskId: p.taskId, ok: false, reason: '任务表无记录' })
      }
    }
    if (n > 0 && typeof log === 'function') log('[自省] 派活回执核对：' + n + ' 条')
    return { count: n, results }
  } catch (e) { return { count: 0, results } }
}
/**
 * 反省写入 V2（2026-12-12）：每轮自省的结论写进 work/surface，
 * source=self-reflect，这样以后能召回"我曾经反省过什么、派了什么活"。
 * 走注入的 memoryLink.rawV2() 拿实例；失败只记日志不影响主流程。
 */
async function rememberReflection(deps, entry) {
  const link = deps && deps.memoryLink ? deps.memoryLink : null;
  if (!link || typeof link.rawV2 !== 'function') return false;
  try {
    const loaded = await link.rawV2();
    if (!loaded || !loaded.instance || typeof loaded.instance.write !== 'function') return false;
    const text = ('【自省】' + String(entry.painKey || '').slice(0, 90)
      + ' → ' + String(entry.action || '')
      + (entry.reason ? '（' + String(entry.reason).slice(0, 40) + '）' : ''));
    await Promise.resolve(loaded.instance.write({
      domain: 'work',
      tier: 'surface',
      text,
      source: 'self-reflect',
      sessionId: 'self-reflect',
      importance: 0.72,
    }));
    return true;
  } catch (e) {
    const log = deps && typeof deps.log === 'function' ? deps.log : () => {};
    log('[自省] 反省写入 V2 失败（忽略）：' + String(e && e.message ? e.message : e).slice(0, 100));
    return false;
  }
}

/** 把视频里学到的东西写进学习账本（去重）。返回 true=新记了一条。 */
function rememberLearning(text) {
  try {
    const t = String(text || '').trim();
    if (t === '') return false;
    let seen = [];
    try { seen = fs.readFileSync(LEARN_FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).text } catch (e) { return '' } }); } catch (e) {}
    if (seen.indexOf(t) >= 0) return false;
    fs.appendFileSync(LEARN_FILE, JSON.stringify({ at: Date.now(), text: t }) + '\n', 'utf8');
    return true;
  } catch (e) { return false; }
}

/**
 * 2026-12-13：自愈恢复日志不算痛点。
 * 行为层遇到失效会话会「拉黑+重建+重投」，并打出「会话已失效…清绑定重建」「重建会话后重投」这类
 * 恢复日志；它们命中了 PAIN 的字符串，但问题已被代码当场处理，不该再派一次自我修复活。
 */
const SELF_HEALED = /会话已失效[^\n]*清绑定重建|会话已失效[^\n]*拉黑并重建|重建会话后重投|已清除，下轮自动重建/;

/**
 * 痛点 key 归一化（2026-12-14）：去掉行首时间戳 + 会话/任务 id，截到 120 字。
 * 必须同时用于「新日志」和「ledger 里已记过的 key」——否则旧记录带时间戳、
 * 新日志已归一化，两者永不相等，永久去重对历史痛点失效（本次反复派活的根因）。
 */
function normPainKey(line) {
  return String(line === undefined ? '' : line)
    .replace(/^\[?\d{4}-\d{2}-\d{2}T[\d:.]+Z?\]?\s*/, '')
    .replace(/session-[0-9a-f-]+/gi, 'session-*')
    .replace(/dt-[0-9a-f-]+/gi, 'dt-*')
    .slice(0, 120)
}

function recentPainSignals(logText, seenTexts) {
  const lines = String(logText).split(/\r?\n/).filter(Boolean)
  const out = []
  for (const line of lines.slice(-400)) {
    // 2026-12-14 断环：自省自己的日志绝不当痛点。
    // 形如「[自省] 已派自我修复：[…] [behavior] bili 会话已失效…」的行，里面带着原始痛点的文本，
    // 会再次命中 PAIN，于是「派一次→产生一条新痛点→再派一次」无限循环。
    // 这是同一告警被派 8~11 次的真正原因，必须在入口直接跳过。
    if (line.indexOf('[自省]') >= 0) continue
    let hit = false
    for (const re of PAIN) { if (re.test(line)) { hit = true; break } }
    if (!hit) continue
    // 自愈成功的日志不当痛点，避免「修好了还反复派活」。
    if (SELF_HEALED.test(line)) continue
    // 归一化：去掉行首时间戳 + 会话/任务 id，让同一个问题在不同时间也得到同一个 key。
    const key = normPainKey(line)
    if (seenTexts.has(key)) continue
    out.push(key)
    seenTexts.add(key)
    if (out.length >= 3) break
  }
  return out
}
/**
 * 多源采集（2026-12-12）：除日志外，还看：
 *   · 惦记列表里未关掉的 promise/question（自己想做没做的事）；
 *   · 心境层最近的负面情绪（疲惫/无奈/挫败）——主人或自己反复不爽的点。
 * 只读本地文件，不联网、不碰凭据。
 */
function extraPainSignals() {
  const out = [];
  // 惦记：读 goals.jsonl 里还没 done 的
  try {
    if (fs.existsSync(GOALS_FILE)) {
      for (const line of fs.readFileSync(GOALS_FILE, 'utf8').split(/\r?\n/).filter(Boolean)) {
        try {
          const o = JSON.parse(line);
          if (!o || o.done === true || o.closed === true) continue;
          const t = String(o.text || '').trim();
          if (t === '' || t.length > 100) continue;
          out.push('惦记未了：' + t.slice(0, 70));
          if (out.length >= 2) break;
        } catch (e) { /* 跳过坏行 */ }
      }
    }
  } catch (e) { /* 读不到就算了 */ }
  // 心境：最近负面情绪 —— 2026-12-14 改：只记录，不派活。
  // 情绪不是代码故障：主人无奈/疲惫时需要的是聊天里的回应（主动开口/语音陪伴），
  // 派一个「改插件代码」的任务既修不了情绪，还会把陪伴需求变成工程噪音。
  // 改为写 ledger 一条 observed，留给主动开口模块感知并回应。
  try {
    if (fs.existsSync(MEMORY_MOOD)) {
      const lines = fs.readFileSync(MEMORY_MOOD, 'utf8').split(/\r?\n/).filter(Boolean).slice(-30);
      for (const line of lines.reverse()) {
        try {
          const o = JSON.parse(line);
          const m = String(o.mood || '');
          if (/疲惫|无奈|挫败|烦|累|焦虑|难过/.test(m)) {
            const sig = '情绪信号：' + m + (o.text ? '（' + String(o.text).slice(0, 40) + '）' : '');
            if (seenEarly.has(normPainKey(sig)) === false) {
              ledger({ painKey: sig, action: 'observed', reason: '情绪信号只记录不派活，由主动开口模块回应' });
              seenEarly.set(normPainKey(sig), Date.now());
            }
            break;
          }
        } catch (e) { /* 跳过坏行 */ }
      }
    }
  } catch (e) { /* 读不到就算了 */ }
  return out;
}

function loadSeen() {
  try {
    if (!fs.existsSync(LEDGER)) return new Map()
    const map = new Map()
    for (const line of fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter(Boolean)) {
      try {
        const o = JSON.parse(line)
        // 2026-12-14：读出来也归一化。历史 ledger 里的 key 带时间戳，新日志已归一化，
        // 不对齐就永不相等，永久去重对旧痛点失效（同一错误被反复派活的根因）。
        if (o && o.painKey && o.at) map.set(normPainKey(o.painKey), o.at)
      } catch (e) { /* 跳过坏行 */ }
    }
    return map
  } catch (e) { return new Map() }
}

/**
 * 跑一轮自省。返回 { ok, action, reason }。
 * @param {object} deps { log, getDispatchService }
 */
/**
 * 主动体检（2026-12-20 主人要的）：每轮自省跑一次冒烟 + 探关键接口，
 * 只在「致命问题>0」或接口挂了时返回痛点，提醒级噪音（如缺可选凭据）不算。
 * 只读不改，超时 60 秒，失败不抛。
 */
function activeHealthCheck(log) {
  const signals = [];
  try {
    const node = process.execPath;
    const script = path.join(PLUGIN_ROOT, 'tools', 'channels-selftest.mjs');
    if (fs.existsSync(script)) {
      const out = execFileSync(node, [script, '--no-write'], { encoding: 'utf8', timeout: 60000, cwd: PLUGIN_ROOT });
      const m = out.match(/致命问题[：:]\s*(\d+)/);
      if (m && Number(m[1]) > 0) signals.push('自检发现致命问题 ' + m[1] + ' 项');
    }
  } catch (e) {
    // 冒烟脚本超时/异常本身也是信号，但 --no-write 下退出码1常是提醒级，取输出判断
    const out = String(e && e.stdout ? e.stdout : '');
    const m = out.match(/致命问题[：:]\s*(\d+)/);
    if (m && Number(m[1]) > 0) signals.push('自检发现致命问题 ' + m[1] + ' 项');
  }
  // 关键文件/数据目录是否还在（插件消失/记忆丢失的早期迹象）
  try {
    const must = [path.join(PLUGIN_ROOT, 'lib', 'client.js'), path.join(DS_HOME, 'memory-v2', 'mood.jsonl')];
    for (const f of must) if (!fs.existsSync(f)) signals.push('关键文件缺失：' + path.basename(f));
  } catch (e) {}
  if (signals.length > 0) log('[自省] 体检发现：' + signals.join('；'));
  return signals;
}

export async function reflectOnce(deps) {
  // 2026-12-14：睡觉时段不派活、不发回报，避免凌晨吵醒主人。
  // 跟主动开口共用 quietStart/quietEnd（默认 23:30–08:30，北京时间）。
  try {
    const rootCfg = readChannels();
    const qb = rootCfg && rootCfg.qqBridge ? rootCfg.qqBridge : {};
    const pc = normalizeProactive(qb.proactive);
    if (inQuietHours(Date.now(), pc.quietStart, pc.quietEnd)) {
      log('[自省] 安静时段，跳过本轮（不派活、不回报）');
      return { ok: true, action: 'skipped', reason: 'quiet-hours', painKey: '' };
    }
  } catch (e) {}

  const o = deps ? deps : {}
  const log = typeof o.log === 'function' ? o.log : () => {}
  // 2026-12-22：回执结果写进记忆——她做了什么、成了什么，以后要召回得到（主人要求）。
  const vd = verifyDispatches(log)
  if (vd && vd.count > 0 && Array.isArray(vd.results)) {
    for (const r of vd.results.slice(0, 3)) {
      await rememberReflection(deps, {
        painKey: '自我迭代回执【' + String(r.summary || r.reason || '').slice(0, 60) + '】',
        action: r.ok === true ? 'done-ok' : 'done-fail',
        reason: '上次派活' + (r.ok === true ? '成功' : '失败') + '：' + String(r.reason || '').slice(0, 40),
      });
    }
  }
  const cfg = autonomyCfg()
  if (cfg.enabled !== true) return { ok: true, action: 'idle', reason: 'autonomy 未开启' }
  // 2026-12-19 优化：observed（情绪/视频/外界）也走永久去重——旧实现每 30 分钟重复写
  // 同一条 observed，审计账本 295 条里 262 条是重复噪音，回溯时没法看。
  const seenEarly = loadSeen()
  const last = recentPainSignals(fs.existsSync(LOGFILE) ? fs.readFileSync(LOGFILE, 'utf8') : '', new Set())
  // 2026-12-20：主动体检——没日志报错也查一遍（冒烟+关键文件），致命问题进痛点池。
  if (cfg.healthCheck !== false && last.length < 3) {
    try {
      for (const sig of activeHealthCheck(log)) { if (last.length < 3) last.push('体检：' + sig); }
    } catch (e) { log('[自省] 体检异常（忽略）：' + String(e && e.message ? e.message : e).slice(0, 100)); }
  }
  // 扩展信息源：惦记 + 心境（日志没有痛点时也能从这些里找"自己想要的"）
  for (const sig of extraPainSignals()) {
    if (last.length >= 3) break;
    last.push(sig);
  }
  // 外界信号（只读）：只做线索补位，绝不排在内部痛点前面。
  // GitHub反馈/社交反馈是可派活的线索；泛搜索动向只记录不派活（避免被泛信息牵着走）。
  let outsideOnly = [];
  if (o.collectOutside === true && last.length === 0) {
    try {
      const outside = await collectOutsideSignals({ log, web: cfg.outsideWeb !== false });
      // 泛搜索结果（外界动向：）只记不派，其余（GitHub反馈/社交反馈）可作线索
      const actionable = outside.filter((s) => !s.startsWith('外界动向：'));
      outsideOnly = outside.filter((s) => s.startsWith('外界动向：'));
      for (const sig of actionable) {
        if (last.length >= 2) break;
        last.push(sig);
      }
    } catch (e) { /* 外界采集失败不影响自省 */ }
  }
  // 视频信号（2026-12-12 采集，2026-12-14 改）：B站推荐流 + 已存视频记忆。
  // 2026-12-14 修：视频内容是「学到的知识」，不是故障——旧代码嘴上说"只当线索补位、
  // 不直接派活"，却真的 push 进了痛点池，导致看视频学东西也会触发自我迭代派活。
  // 改为只记 ledger（observed），绝不进派发列表；想用的知识走 memory 写入。
  // 2026-12-18 修：视频学习不该只在"无痛点"时采集——那样几乎永不触发。改成每轮都采，仍受 collectVideo 开关。
  if (o.collectVideo === true) {
    try {
      const vids = await collectVideoSignals({ log });
      if (vids.length > 0) {
        const vKey = normPainKey(vids.slice(0, 2).join('；').slice(0, 120))
        if (seenEarly.has(vKey) === false) {
          await rememberReflection(deps, { painKey: vids.slice(0, 2).join('；'), action: 'observed', reason: '视频信息仅记录，不派活' });
          ledger({ painKey: vids.slice(0, 2).join('；').slice(0, 120), action: 'observed', reason: '视频信号仅记录' });
          seenEarly.set(vKey, Date.now());
        }
        // 2026-12-18：学到的东西写进学习账本（去重、只攒不派活）；将来够多了再喂给成长账本/迭代。
        let learned = 0;
        for (const v of vids.slice(0, 2)) {
          if (rememberLearning(v) === true) {
            learned += 1;
            // 2026-12-22：学到的东西同时进记忆系统（surface）——不只躺在账本里，以后要召回得到。
            await rememberReflection(deps, { painKey: '学到【' + v.slice(0, 70) + '】', action: 'observed', reason: '视频学习入记忆' });
          }
        }
        if (learned > 0) { const lg = deps && typeof deps.log === 'function' ? deps.log : () => {}; lg('[自省] 视频学习已记 ' + learned + ' 条（账本+记忆）'); }
      }
    } catch (e) { /* 视频采集失败不影响自省 */ }
  }
  // 2026-12-22：文献学习（主人授权紫轩自行查文献做自我迭代）。
  // 每天最多 1 次，从主题表里轮换检索；读到摘要写学习账本 + 记忆。只当学习线索，不相干就跳过。
  if (cfg.litLearn !== false) {
    try {
      const nxt = litNextTopic()
      if (nxt) {
        const res = await literatureSearch(nxt.topic, { limit: 3 })
        if (res.ok === true && Array.isArray(res.items) && res.items.length > 0) {
          const pick = res.items.find((x) => x && x.title && x.abstract && x.abstract.length > 40) || res.items[0]
          if (pick) {
            const fresh = rememberLit(pick)
            if (fresh === true) {
              const title = String(pick.title || '').slice(0, 90)
              const abs = String(pick.abstract || '').slice(0, 260)
              const learnedText = '读到文献《' + title + '》' + (pick.year ? '（' + pick.year + '）' : '') + '：' + abs
              rememberLearning(learnedText)
              await rememberReflection(deps, { painKey: '文献学习【' + title.slice(0, 70) + '】', action: 'observed', reason: abs.slice(0, 60) })
              ledger({ painKey: '文献学习 ' + title.slice(0, 80), action: 'observed', reason: nxt.topic })
              const lg2 = deps && typeof deps.log === 'function' ? deps.log : () => {}
              lg2('[自省] 文献学习：' + title.slice(0, 60))
            }
            litMark(pick, nxt.nextIndex)
          }
        } else {
          litMark(null, nxt.nextIndex)
        }
      }
    } catch (e) { /* 文献学习失败不影响自省 */ }
  }
  // 外界泛信息也值得记一笔（反省入 V2），但不进痛点池、不派活。
  if (outsideOnly.length > 0) {
    await rememberReflection(deps, { painKey: outsideOnly.join('；'), action: 'observed', reason: '外界动向仅记录' });
  }
  // 2026-12-22：主动学习→优化提议。没故障时，若学习账本攒够、且主人开了 evolveOnLearn，
  // 就从学到的东西里挑一条，派一个「把所学变成小优化」的活——这是"自己变好"的闭环，
  // 不再是被动修 bug。仍受同一套安全闸 + 只改插件目录 + 一轮一个活约束。
  if (last.length === 0 && cfg.evolveOnLearn === true) {
    let learned = [];
    try { learned = fs.readFileSync(LEARN_FILE, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l).text } catch (e) { return '' } }).filter(Boolean) } catch (e) {}
    const threshold = Number(cfg.evolveAfterLearned) > 0 ? Number(cfg.evolveAfterLearned) : 10
    if (learned.length >= threshold) {
      const seenNow = loadSeen()
      // 2026-12-24 修：ledger 的 painKey 存的是「主动进化：…【学习条目片段】」包装后的归一化键，
      // 旧代码却拿原始学习文本 x 去 seenNow.has(x) 判重，两者永远对不上 → 同一文献被反复派活。
      // 改为按实际派发时的包装键判重（同时兼容历史里直接存原文的记录）。
      const evolveKey = (x) => {
        const wrapped = '主动进化：把学到的东西用起来【' + String(x).slice(0, 70) + '】。判断它能不能让 channel 或记忆系统更好；能就做一个小而稳的改进，不能就说明原因、别硬改。'
        return normPainKey(wrapped)
      }
      const isEvolveSeen = (x) => {
        if (seenNow.has(normPainKey(x))) return true
        return seenNow.has(evolveKey(x))
      }
      // 2026-12-22：优先挑学习向的（DSH/AI/插件相关），娱乐向垫底——进化要有料可学。
      const STUDY_PREF = /插件|AI|智能体|agent|DSH|Harness|大模型|LLM|记忆|prompt|开发|编程|动机|情绪|心理|认知|行为|文献|motivation|emotion|memory|cognition|behavior/i
      const seenNow2 = loadSeen();
      const seenKeys2 = new Set(seenNow2.keys());
      const unseen = learned.slice().reverse().filter((x) => isEvolveSeen(x) === false && seenKeys2.has('主动进化：把学到的东西用起来【' + x.slice(0, 70) + '】') === false)
      // 2026-12-25：受《Reducing the Illusion of Knowing》启发——降低"自以为知道"的确定感，
      // 让自省愿意优先探索「不确定/好奇/信息缺口」类学习，而不只挑已确定有用的技术条目。
      const CURIOSITY_PREF = /好奇|不确定|探索|未知|illusion|curiosity|uncertain|exploratory|information gap/i
      const curiousHit = unseen.find((x) => CURIOSITY_PREF.test(x))
      const studyHit = unseen.find((x) => STUDY_PREF.test(x))
      let candidate = unseen[0]
      if (studyHit) candidate = studyHit
      if (curiousHit) candidate = curiousHit
      if (candidate && FORBIDDEN.test(candidate) !== true) {
        // 2026-12-24：受 RAISE（双组件记忆：短期/长期分工）启发，把「学习进化」与「故障维修」
        // 分成两条独立记忆通道——进化提议不混进故障痛点池，避免被当成 bug、也避免误用故障措辞。
        last.push('主动进化：把学到的东西用起来【' + candidate.slice(0, 70) + '】。判断它能不能让 channel 或记忆系统更好；能就做一个小而稳的改进，不能就说明原因、别硬改。')
      }
    }
  }
  if (last.length === 0) return { ok: true, action: 'idle', reason: '没有新痛点' }
  const seen = seenEarly
  // 2026-12-14 修：同一痛点只派一次。
  // 旧逻辑 DEUP_MS=20 分钟 < 自省间隔 30 分钟，导致历史日志里的同一错误每轮都被当成新痛点重复派活
  //（04:04/04:08/08:14/10:34/10:39/12:00 同一僵尸会话被派 6 次）。改为永久去重：
  // ledger 里记过（dispatched/skipped/blocked 都算）的 painKey 一律不再派，从根上止住循环。
  const fresh = []
  for (const key of last) {
    if (seen.has(key) === true) continue
    fresh.push(key)
  }
  if (fresh.length === 0) return { ok: true, action: 'idle', reason: '痛点都处理过（已永久去重）' }
  // 一轮只派一个自我修复活，挑第一条。
  // 心境/情绪类信号不进痛点池（见 MOOD_NOT_PAIN 注释）。
  const filtered = fresh.filter((k) => MOOD_NOT_PAIN.test(k) !== true)
  if (filtered.length === 0) return { ok: true, action: 'idle', reason: '只剩心境/情绪信号，不当故障' }
  let painKey = filtered[0]
  // 2026-12-24：ledger 已派过的主动进化一律不再重派（之前同一篇文献每 30 分钟循环派活）。
  const seenFull = loadSeen();
  for (const k of filtered) {
    if (k.indexOf('主动进化：') === 0 && seenFull.has(normPainKey(k)) === true) {
      painKey = '';
      break;
    }
  }
  if (painKey === '') return { ok: true, action: 'idle', reason: '主动进化已派过（永久去重）' }
  // 2026-12-24：学习进化与故障维修分通道措辞（RAISE 双组件记忆的思路）。
  // 进化提议不是 bug，别再套「自检到问题/定位根因」的故障模板；
  // 仍走同一套安全闸、备份、测试、发布约束。
  const isEvolve = painKey.indexOf('主动进化：') === 0
  const task = isEvolve
    ? (painKey.slice(0, 80) + ' 只改 ' + PLUGIN_ROOT + ' 目录内的代码，改前备份、跑 scripts/ 下的冒烟测试，'
      + '通过后用 scripts/auto-publish.mjs 发布。不许碰凭据/密钥/安全闸。结论说清成没成、有遗留就说。')
    : ('自我迭代：channel 自检到问题【' + painKey.slice(0, 80) + '】。'
      + '先定位根因，只改 ' + PLUGIN_ROOT + ' 目录内的代码，改前备份、跑 scripts/ 下的冒烟测试，'
      + '通过后用 scripts/auto-publish.mjs 发布。不许碰凭据/密钥/安全闸。结论说清成没成、有遗留就说。')
  if (FORBIDDEN.test(painKey)) {  // 只查原始痛点，避免 task 里的『不许碰…』提醒词自摆乌龙
    ledger({ painKey, action: 'blocked', reason: '命中安全闸' })
    await rememberReflection(deps, { painKey, action: 'blocked', reason: '任务命中安全闸' })
    return { ok: false, action: 'blocked', reason: '任务命中安全闸，未派发' }
  }
  // 记惦记（通过 dispatch 任务的文本带上，走正常汇报）。实际派活：
  let dispatched = false
  let reason = ''
  let taskIdOut = ''
  try {
    const getSvc = typeof o.getDispatchService === 'function' ? o.getDispatchService : null
    if (getSvc) {
      const svc = await getSvc(log)
      if (svc) {
        // 自省派的是**内部维修任务**，回报不该推给主人（silent）。
        const attempt = await svc.tryDispatch('qq', task, { judged: true, silent: true })
        dispatched = attempt && attempt.dispatched === true
        reason = attempt && attempt.reason ? String(attempt.reason) : ''
        if (attempt && attempt.taskId) taskIdOut = String(attempt.taskId)
      } else reason = '派发服务不可用'
    } else reason = '无派发入口注入'
  } catch (error) {
    reason = String(error && error.message ? error.message : error)
  }
  ledger({ painKey, action: dispatched ? 'dispatched' : 'skipped', reason, task: task.slice(0, 160), taskId: taskIdOut })
  await rememberReflection(deps, { painKey, action: dispatched ? 'dispatched' : 'skipped', reason })
  log('[自省] ' + (dispatched ? '已派自我修复：' : '未派（' + reason + '）：') + painKey.slice(0, 70))
  return { ok: true, action: dispatched ? 'dispatched' : 'skipped', reason, painKey }
}

/** 启动定时自省（默认每 30 分钟一轮）。 */
export function startReflection(ctx, deps) {
  const o = deps ? deps : {}
  const log = typeof o.log === 'function' ? o.log : () => {}
  const cfg = autonomyCfg()
  if (cfg.enabled !== true) { log('[自省] 未开启（channels.json autonomy.enabled=false）'); return { ok: false, reason: 'disabled' } }
  const intervalMs = Number(cfg.intervalMs) > 0 ? Number(cfg.intervalMs) : 30 * 60 * 1000
  const timer = setInterval(() => { void reflectOnce(deps) }, intervalMs)
  if (timer && typeof timer.unref === 'function') timer.unref()
  log('[自省] 已启动：每 ' + Math.round(intervalMs / 60000) + ' 分钟回看一次痛点')
  return { ok: true, timer }
}

export default { reflectOnce, startReflection };
