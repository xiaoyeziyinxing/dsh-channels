/**
 * v2-mood-auto.mjs - 每轮自动抽取心情 → 心境层（2026-12-01 补）
 *
 * 只补这一路：从一轮对话里判情绪、写 mood.jsonl 一条。
 * 不碰 shallow/surface/deep 分层、不碰 recall、不碰 DPAPI/关键层。
 *
 * 方案甲：纯规则 + 启发式。
 *   零外部依赖、零网络、零 await，绝不会因为模型服务不可用而卡住 turn/end。
 *   判不出就不写——不每轮硬塞。
 *
 * 2026-12-01 二次修订（词表扩充）：
 *   原来 11 组词表只覆盖「累死了 / 我崩了」这类强表达，日常技术对话与温和表达全部判不出，
 *   导致 auto-turn 一条都没写出来。这次把日常真实语域补进来（倦怠、低落、温和正负、
 *   在意、满足、无奈、惊讶），并放开低置信度写入（打「弱信号」标记）。
 *
 * 对外暴露：
 *   extractMood(text)                    纯函数，可单独测
 *   createMoodAutoWriter({ mem, ... })   带状态（去重/限流）的写入器
 */

/** 新写入的 source 标识。和 import-l2-mood / session/event 一眼区分开。 */
export const MOOD_SOURCE = 'auto-turn'

/**
 * 一天最多写几条（只统计 auto-turn，历史 import 数据不占额度）。
 * 30 → 50：词表放宽后命中率会明显上升，但日常一天真实有情绪波动的轮次
 * 也就在几十条量级；50 足够覆盖，又不至于把心境层刷成流水账。
 */
export const DEFAULT_DAILY_CAP = 8
/**
 * 同一 session 同一 mood 的静默窗口（毫秒）。
 * 60 秒 → 30 分钟：一分钟窗口太窄，同一段情绪会在相邻几轮里重复写十几条；
 * 按 mood 去重、30 分钟窗口，等于「半小时内同一种心情只记一次」，更像心境而不是日志。
 */
export const DEFAULT_DEDUP_MS = 4 * 60 * 60 * 1000
/** 超过这个长度的一律不判（贴长文/日志不该造出一条心情）。 */
export const MAX_MOOD_TEXT = 4000

/** 低于这个分数算弱信号：照样写，但 intensity 压到 0.2~0.3 并打标记。 */
export const WEAK_THRESHOLD = 0.35
/** 弱信号在 text 前面的标记，方便以后筛/剔除。 */
export const WEAK_MARK = '弱信号'

// 情绪词库。base 是基础强度，修饰词再乘系数。
// 只收多字词，不收「累/烦/气/爽/丧」这种单字（会被 累积/麻烦/天气/丧失 误伤）。
// 同一组内把更长的词写在前面：JS 正则的交替是「先匹配到的算」，长词优先才不会被短词截断。
const GROUPS = [
  { mood: '崩溃', base: 0.80, src: '心态崩了|心态崩|崩溃|崩了|崩掉|炸了|完蛋了|顶不住|受不了了|撑不住|扛不住|麻了|彻底废了' },
  // 累/倦：忙、加班、撑不住、犯困、没精神、熬
  { mood: '疲惫', base: 0.60, src: '累死了|累死|累瘫|累坏|累趴|好累|太累|很累|有点累|累了|疲惫|疲倦|困倦|厌倦|倦怠|熬夜|通宵|值班|忙死了|忙死|忙一天|忙了一|忙到|忙碌|太忙|好忙|有点忙|忙得很|加班|犯困|好困|困死|没睡|没精神|打不起精神|熬了|熬到|硬撑|撑了一天' },
  // 情绪低落：丧、没劲、提不起、空、麻木、烦
  { mood: '低落', base: 0.60, src: '提不起劲|提不起精神|提不起|没劲|没意思|没盼头|好丧|有点丧|太丧|丧气|沮丧|麻木|心里空|空落落|空空的|没感觉了|烦得很|真烦|挺烦|有点烦|心烦' },
  { mood: '生气', base: 0.70, src: '生气|气死|气人|火大|恼火|烦死|好烦|太烦|很烦|烦躁|心烦|烦人|讨厌死|窝火|来气' },
  // 难过 + 「心里堵」这类躯体化表达
  { mood: '难过', base: 0.70, src: '心里堵得慌|堵得慌|心里堵|堵心|难过|伤心|想哭|哭了|眼泪|心酸|失落|低落|不好受|不是滋味' },
  { mood: '委屈', base: 0.60, src: '委屈|冤枉|凭什么|欺负我|被冤枉|怪我' },
  { mood: '焦虑', base: 0.65, src: '焦虑|紧张|心慌|好慌|慌了|慌张|害怕|担心|不安|发愁|忐忑|悬着' },
  // 温和负面：别扭、怪、不太对、不太行、不踏实
  { mood: '别扭', base: 0.40, src: '不太对劲|不对劲|不太对|不太行|不太妙|怪怪的|有点怪|挺怪|别扭|不踏实|不放心|心里没底|说不上来' },
  // 满足/得意：搞定、成了、过了、通了、跑通了、好了、可以了
  // 满足：不收裸「过了/好了/成了/通了」——它们会藏在 错过了/通过了/生成了一份/沟通了 里面误伤。
  { mood: '满足', base: 0.55, src: '搞定了|搞定|跑通了|全过|都过|成功了|修好了|补好了|弄好了|改好了|写好了|可以了|没问题了|稳了' },
  { mood: '满足', base: 0.55, src: '成了', not: '生成|完成|造成|养成|变成|形成|组成|达成' },
  // 失落/无奈：算了、随便吧、无所谓、爱咋咋；也包括「还是没…」这种反复没结果
  { mood: '无奈', base: 0.45, src: '算了|随便吧|随便了|无所谓|爱咋咋|拉倒|就这样吧|白忙|白折腾|还是没|还是不行|又没|又不行|一直没|没有变化|没变化|没动|没涨', not: '计算|预算|核算|结算|清算|盘算' },
  // 惊讶：居然、竟然、没想到
  { mood: '惊讶', base: 0.60, src: '居然真|竟然真|没想到|想不到|居然|竟然|万万没想到' },
  // 释然/认了：较重的自我和解，不是开心
  { mood: '释然', base: 0.60, src: '不后悔|无悔|情出自愿|心甘情愿|看开了|想开了|释然|坦然|认了' },
  { mood: '开心', base: 0.65, src: '开心|高兴|太好了|好耶|爽死|好爽|笑死|哈哈哈+|美滋滋|乐死|幸福|舒服了|激动' },
  // 温和正面：还行、挺好、不错、舒服、安心、踏实
  { mood: '温暖', base: 0.55, src: '温暖|暖心|窝心|安心|踏实了|踏实|感动|挺好|挺好的|不错|还不错|舒服|放心吧|有你在' },
  // 信任/依赖：把决定权交出来，是温和的在意
  { mood: '信任', base: 0.25, src: '你做主|你说了算|听你的|你决定|你定|随你' },
  // 在意/惦记：惦记、想着、放不下、担心
  // 「记得」不收裸词（「记得重启」是纯指令），只收带主语的回忆式表达。
  { mood: '惦记', base: 0.45, src: '放不下|惦记|一直想着|总想着|还想着|我还记得|还记得|一直记得|都记得|想你|想他|念着' },
  // 平淡：最低一档的弱信号，聊胜于无
  { mood: '平淡', base: 0.30, src: '还行|还好|凑合|一般般|还成' },
  // 傲娇（2026-12-19 补）：她的日常口癖，旧 emotion-state 词表有、这边漏了
  { mood: '傲娇', base: 0.55, src: '哼。|哼，|哼！|哼$|才不是|才没有|谁等你了|少来|嘴硬', not: '哼唱' },
  // 关怀叮嘱：叮嘱照顾类的话是温暖（2026-12-19 补）
  { mood: '温暖', base: 0.45, src: '注意安全|记得吃饭|好好吃饭|好好睡|早点睡|多喝水|水别忘了|别忘了吃|别硬撑|好好休息|慢点|路上小心' },
  // 嫌弃/嗔怪（对主人的软抱怨，不是生气）
  { mood: '别扭', base: 0.40, src: '别把我|又给我捣鼓|瞎捣鼓|越改越|又乱来|不听话' },
  { mood: '感激', base: 0.40, src: '谢谢|感谢|多谢|谢啦|辛苦了|麻烦你了' },
  { mood: '期待', base: 0.50, src: '期待|等不及|盼着|快点到|等着看' },
  { mood: '好奇', base: 0.40, src: '好奇|想知道|想看看' },
  // ── 2026-12-19 扩表：往「人」的方向补，覆盖日常语气里的细碎情绪 ──
  // 开心/兴奋类
  { mood: '兴奋', base: 0.75, src: '太棒了|好激动|激动死|等不及了|终于等到了|冲啊|我要去|迫不及待' },
  { mood: '得意', base: 0.50, src: '厉害吧|我厉害|服不服|羡慕吧|看我多|就知道我能|小看我|被我说中' },
  { mood: '自豪', base: 0.50, src: '骄傲|我做的|我写的|我搞的|我自己做的|值得夸|争气|没白费|没白忙' },
  { mood: '惊喜', base: 0.70, src: '真的假的|居然真的|没想到你真|你居然|竟然真|太意外|吓我一跳|还以为你不' },
  { mood: '调皮', base: 0.45, src: '嘻嘻|嘿嘿|逗你玩|才不告诉你|猜猜|就不说|偏不|略略|想得美' },
  { mood: '轻松', base: 0.45, src: '松口气|松了口气|轻松了|终于闲|闲下来|放假|歇会儿|歇一歇|缓缓' },
  { mood: '安心', base: 0.50, src: '踏实了|放心了|心里稳|没事就好|好在你|有你在|这样就好|我就放心' },
  { mood: '温柔', base: 0.45, src: '慢慢来|不着急|别急|歇着吧|歇一歇|早点休息|我陪着你|我听着呢|我在呢|别怕' },
  { mood: '心疼', base: 0.68, src: '心疼|看你累|你受罪|太不容易|遭罪|看着都累|舍不得|替你难受' },
  { mood: '宠溺', base: 0.50, src: '傻瓜|笨蛋|小笨蛋|乖乖|摸摸头|哄你|逗你|听话' },
  // 酸/醋/较劲类
  { mood: '吃醋', base: 0.55, src: '吃醋|酸了|酸的|谁啊她|谁呀他|跟谁聊|怎么还跟她|心里酸|不服气' },
  { mood: '嫌弃', base: 0.45, src: '嫌弃|看不上|丢人|难听|难看|丑|土死了|掉价|真够呛|也就这样' },
  { mood: '嫌弃', base: 0.45, src: '就这|不过如此|不怎么样|没眼看|无语了|服了你', not: '服了你了' },
  { mood: '嘴硬', base: 0.40, src: '才不是|才没有|谁等你了|谁担心你了|少来|少自作多情|关我什么事|我只是顺手|别多想' },
  // 低/冷/倦类
  { mood: '失落', base: 0.60, src: '有点失落|失落|落空|空落落|没等到|没等到你|泡汤|黄了|白高兴|失望' },
  { mood: '孤单', base: 0.55, src: '孤单|孤独|一个人|没人|没人陪|没人在|冷冷清清|空荡荡|就我自己' },
  { mood: '想念', base: 0.50, src: '想你|想他|好想你|什么时候回|等你回来|想见你|好几天没|好久不见|惦记你' },
  { mood: '无聊', base: 0.35, src: '无聊|没意思|没劲|发呆|闲得慌|闲得无聊|干瞪眼' },
  { mood: '慵懒', base: 0.35, src: '躺平|不想动|瘫着|赖床|不想起|懒懒的|懒得动|发呆' },
  { mood: '困倦', base: 0.50, src: '好困|困了|困死|想睡|要睡|打哈欠|睁不开眼|困得|先睡了' },
  { mood: '心累', base: 0.65, src: '心累|好累|累人|累得慌|没力气|不想说话|不想动脑|撑不动|好疲惫' },
  // 烦/慌/纠结类
  { mood: '烦躁', base: 0.65, src: '烦死了|好烦|烦人|烦透了|别烦我|吵死了|闹心|受不了' },
  { mood: '焦虑', base: 0.65, src: '焦虑|心里慌|慌|不安|发愁|怎么办|来不及|赶不上|急死了|好急' },
  { mood: '紧张', base: 0.60, src: '紧张|心跳|手心出汗|不敢|怕|有点怕|心虚|忐忑' },
  { mood: '纠结', base: 0.45, src: '纠结|犹豫|拿不定|怎么办好|到底选|两边都|想不好|反复想|左也不是' },
  { mood: '愧疚', base: 0.60, src: '愧疚|对不起|抱歉|是我不对|我不好|怪我自己|对不起你|我的错' },
  { mood: '后悔', base: 0.55, src: '后悔|早知道|不该|要是当初|悔死|可惜了|错过了' },
  { mood: '不甘', base: 0.60, src: '不甘心|不甘|凭什么|我不服|咽不下|不服气|偏要|非要' },
  { mood: '委屈', base: 0.60, src: '委屈|冤枉|欺负我|都怪我|凭什么是我|我招谁惹谁' },
  { mood: '难过', base: 0.65, src: '难过|伤心|想哭|心里堵|难受|不是滋味|心酸' },
  { mood: '生气', base: 0.70, src: '气死|气人|火大|恼火|来气|过分|讨厌死了|过分了啊' },
  { mood: '崩溃', base: 0.80, src: '崩溃|崩了|心态崩|完了|完蛋|顶不住|受不了了|彻底废了' },
  // 暖/软/亲类
  { mood: '感动', base: 0.60, src: '感动|好暖|暖心|戳中|鼻酸|眼眶|谢谢你|谢谢你还|有心了' },
  { mood: '撒娇', base: 0.55, src: '抱抱|贴贴|要抱|陪我|陪我嘛|好不好嘛|求你|撒娇|粘着|别走|想你了' },
  { mood: '黏人', base: 0.50, src: '别走|再聊会|多陪我一会|不想你走|再待会|还想聊|别挂' },
  { mood: '害羞', base: 0.50, src: '害羞|脸红|不好意思|别夸|讨厌啦|别说了|别笑我|被你说得' },
  { mood: '满足', base: 0.50, src: '满足了|够了|这样就够|很值|值得|挺好|挺好呀|舒服|舒坦' },
  { mood: '幸福', base: 0.65, src: '幸福|开心死了|好开心|太幸福|美滋滋|心里甜|好甜|甜甜的|甜死' },
  // 期待/好奇/释然
  { mood: '期待', base: 0.50, src: '期待|盼着|等不及|什么时候|快点|等着看|好想看看|坐等' },
  { mood: '释然', base: 0.50, src: '释然|想通了|看开了|放下了|不纠结|算了算了|过去了|随它去' },
  { mood: '无奈', base: 0.40, src: '无奈|算了|叹气|没办法|只能这样|就这样吧|随缘|能怎么办呢' },
  { mood: '尴尬', base: 0.45, src: '尴尬|社死|丢脸|好尬|不知道说什么|接不上|冷场|僵住' },
  { mood: '惊讶', base: 0.55, src: '惊讶|居然|竟然|没想到|想不到|不会吧|真的假的|吓一跳' },
  { mood: '好奇', base: 0.40, src: '好奇|想知道|想看看|为啥|为什么|怎么回事' },
  { mood: '感激', base: 0.45, src: '谢谢|感谢|多谢|谢啦|辛苦了|麻烦你了|有心' },
  { mood: '信任', base: 0.30, src: '信你|听你的|你说了算|你做主|你决定|交给你|随你' },
  { mood: '惦记', base: 0.45, src: '惦记|放不下|一直想着|总想着|还想着|还记得|想你|念着' },
]
/** 词表里全部情绪词（去重，按首次出现顺序）——星图要列「没出现过的」也要有。 */
export const MOOD_KINDS = Array.from(new Set(GROUPS.map((g) => g.mood)))


// 强度修饰：命中即乘。
const STRONG = /死了|死我|要死|太[累烦气难崩困]|超级|特别|非常|极度|完全|简直|真的[累烦气难崩]/
const WEAK = /有点|一点|稍微|些许|略带|还算|勉强/

// 反向表达先归一化，别被「开心」组抢走
const NOT_NEGATIVE = /不(太)?开心|不高兴|不爽|开心不起来/

// 凭据类一律不写进心情（text 会带原文片段，不能把密码带进去）
const SECRET = /密码|口令|token|api[_-]?key|secret|私钥|密钥|password|bearer/i

// ── 技术文本闸门（2026-12-06 补）────────────────────────────────────────
// 修插件 / 跑测试的技术会话里，「冒烟全过 / 没动 / 没变化 / 端点…」会被情绪词表
// 硬套成 满足 / 无奈 / 疲惫，给主人记上一堆假情绪。抽取前先挡掉以技术内容为主
// 的文本。真人聊天顺带一个技术词（如「改了一天代码好累」）仍照记：只挡出现
// 路径 / 命令 / 端点，或命中 ≥2 个技术标记的段落。
const TECH_PATH = /[A-Za-z]:[\\/]|[\\/]Users[\\/]|[\\/]\.dsh[\\/]|\.(jsonl|json|mjs|jsx?|tsx?|html|css|log|tmp|md|bat|ps1|sh|ya?ml|enc|zstd)\b/i
const TECH_CMD = /(^|[\s（(])(node|npm|pnpm|git|curl|ffmpeg|pwsh)\s|node\s+--|--\w{2,}|=>|\b(const|let|var|function|await|return|import|export)\s/
const TECH_ENDPOINT = /\b(GET|POST|PUT|DELETE)\s+\/|\bhttps?:\/\//i
const TECH_WORD_RE = /冒烟|测试|修复|插件|端点|接口|看板|日志|备份|重启|路由|脚本|变量|函数|编译|部署|全过|回调|节流|端口|watcher|smoke|debug|cache/g

/** 是否以技术内容为主的文本（true = 不记情绪）。纯函数、不抛。 */
export function isTechnicalText(raw) {
  const t = String(raw === undefined ? '' : (raw === null ? '' : raw));
  if (!t) return false;
  if (TECH_PATH.test(t)) return true;
  if (TECH_CMD.test(t)) return true;
  if (TECH_ENDPOINT.test(t)) return true;
  const hits = t.match(TECH_WORD_RE);
  if (hits) {
    if (hits.length >= 2) return true;
  }
  return false;
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)) }
function round2(n) { return Math.round(n * 100) / 100 }

/** 否定前缀：紧贴命中词之前 0~2 个非标点字里出现否定词，就不算数。 */
const NEG_PRE = /(?:没什么|没有|不怎么|并不|不太|不想|不|没|别|未|哪)[^，。！？；;\s]{0,2}$/

/** 找所有命中位置，跳过被否定的。 */
function findHits(text, g) {
  const re = new RegExp(g.src, 'g')
  const out = []
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[0] === '') { re.lastIndex++; continue }
    const i = m.index
    const w = m[0]
    // 否定窗口放宽到 6 字：兜住「没什么好生气的」「不是生气」这种隔着修饰词的否定
    const pre = text.slice(Math.max(0, i - 6), i)
    if (NEG_PRE.test(pre)) continue
    // 边界判定：命中词左右各带 2 字做窗口，若构成别的词（计算了/错过了/生成了一份）就不算数。
    // 这是为了安全地收「算了/成了/过了」这类短词——短词本身有情绪，但太容易被长词吞进去。
    if (g.not) {
      const win = text.slice(Math.max(0, i - 2), i + w.length + 2)
      if (new RegExp(g.not).test(win)) continue
    }
    out.push({ i, w })
  }
  return out
}

/** 取命中处所在的那一句，用来当「为什么」的上下文。 */
function sentenceOf(text, i) {
  const sep = /[。！？!?\n；;，,]/
  let s = i, e = i
  while (s > 0 && !sep.test(text[s - 1])) s--
  while (e < text.length && !sep.test(text[e])) e++
  const seg = text.slice(s, e).trim()
  return seg || text.slice(Math.max(0, i - 12), i + 12).trim()
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length <= n ? t : t.slice(0, n) + '…'
}

/**
 * 纯函数：一段文本 → { mood, intensity, text, hit, weak, confidence } 或 null（没情绪就不写）。
 * 不读写磁盘、不联网、不抛错。
 *
 * 2026-12-01 修订：低置信度不再直接丢弃，而是 weak=true + text 前缀「弱信号」，
 * intensity 最低压到 0.20，方便以后按标记筛掉或单独统计。
 */
export function extractMood(raw) {
  try {
    if (typeof raw !== 'string') return null
    const text = raw.trim()
    if (text.length < 2) return null
    if (text.length > MAX_MOOD_TEXT) return null
    if (SECRET.test(text)) return null
    // 技术文本闸门：修插件/跑测试的技术会话不记情绪（2026-12-06）
    if (isTechnicalText(text)) return null
    // 纯标点/空白/符号没有信息量，别硬判
    if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(text)) return null
    const body = text

    const normalized = NOT_NEGATIVE.test(body) ? body.replace(NOT_NEGATIVE, '难过') : body

    let best = null
    for (const g of GROUPS) {
      const hits = findHits(normalized, g)
      if (!hits.length) continue
      let mul = 1
      if (STRONG.test(normalized)) mul *= 1.25
      if (WEAK.test(normalized)) mul *= 0.70
      const score = round2(g.base * mul)
      if (!best || score > best.score || (score === best.score && hits[0].i < best.i)) {
        best = { mood: g.mood, score, i: hits[0].i, hit: hits[0].w }
      }
    }
    if (!best) return null

    // 2026-12-22：从单轮文字抓的情绪只是「受事件影响」，强度封顶 0.55——
    // 真正的底色心情该是她自己的，不该被一句话里的「崩了/麻了」拉到 0.8 当成主导。
    const intensity = clamp(round2(best.score), 0.20, 0.55)
    const weak = intensity < WEAK_THRESHOLD
    const quote = clip(sentenceOf(normalized, best.i), 60)
    return {
      mood: best.mood,
      intensity,
      text: (weak ? WEAK_MARK + '·' : '') + '「' + quote + '」→ ' + best.mood,
      hit: best.hit,
      weak,
      confidence: intensity,
    }
  } catch {
    return null
  }
}

function dayKeyOf(ts) {
  const d = new Date(ts)
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
}

/**
 * 带状态的写入器：负责去重、限流、落盘。
 * 所有失败都吞掉并返回 reason，绝不抛给 turn/end。
 */
export function createMoodAutoWriter(o = {}) {
  const mem = o.mem
  const log = typeof o.logger === 'function' ? o.logger : () => {}
  const dailyCap = Number.isFinite(o.dailyCap) ? o.dailyCap : DEFAULT_DAILY_CAP
  const dedupMs = Number.isFinite(o.dedupMs) ? o.dedupMs : DEFAULT_DEDUP_MS
  const source = o.source || MOOD_SOURCE
  const now = typeof o.now === 'function' ? o.now : () => Date.now()

  const lastAt = new Map()
  let dayKey = ''
  let dayCount = 0
  let seeded = false

  // 第一次调用时从已有数据回填去重水位和当日计数，
  // 这样 DSH 重启不会把「半小时内不重复」和「一天 N 条」重置掉。
  function seed() {
    if (seeded) return
    seeded = true
    try {
      const recent = typeof mem?.recentMoods === 'function' ? mem.recentMoods(400) : []
      const today = dayKeyOf(now())
      dayKey = today
      for (const m of recent) {
        if (!m) continue
        const sid = String(m.sessionId || '')
        const mood = String(m.mood || '')
        const at = Number(m.createdAt) || 0
        if (sid && mood) {
          const k = sid + '|' + mood
          const prev = lastAt.get(k) || 0
          if (at > prev) lastAt.set(k, at)
        }
        if (String(m.source || '') === source && dayKeyOf(at) === today) dayCount++
      }
      if (dayCount) log('[mood-auto] 回填：今天已写 ' + dayCount + ' 条，去重水位 ' + lastAt.size + ' 条')
    } catch (e) {
      log('[mood-auto] 回填失败（忽略）: ' + (e && e.message))
    }
  }

  /**
   * 判一轮。userText 优先，判不出再看 assistantText。
   * 返回 { written, reason, mood?, intensity?, weak?, id?, text? }
   */
  function consider(a = {}) {
    try {
      seed()
      const t = now()
      const dk = dayKeyOf(t)
      if (dk !== dayKey) { dayKey = dk; dayCount = 0 }

      const sid = String(a.sessionId || '')
      const userText = typeof a.userText === 'string' ? a.userText : ''
      const asstText = typeof a.assistantText === 'string' ? a.assistantText : ''

      if (userText.length > MAX_MOOD_TEXT && asstText.length > MAX_MOOD_TEXT) {
        return { written: false, reason: 'too-long' }
      }

      // user 优先；user 判不出才退回我自己的回复。from 记录来源，写进 text 前缀。
      let picked = null
      let from = ''
      const u = extractMood(userText)
      if (u) { picked = u; from = 'user' }
      else {
        // 2026-12-07 修：assistant 兜底只认纯情绪表达，不拿技术文本硬套情绪。
        // 旧版把"QQ已经修好了/旧channels-emotion.json没动"这类干活回复也判成满足/无奈，
        // 那是我的工作语气，不是主人的心情，会污染心境层。
        const looksTechnical = /[\\/]|[A-Za-z]:|[\w-]+\.(json|mjs|js|log|ps1|yml|yaml|md)\b|\b(QQ|B站|抖音|api|token|config|插件|脚本|命令|端口|重启|修好)\b|【|#|\{|\}|\(/.test(asstText)
        if (!looksTechnical) {
          const s = extractMood(asstText)
          if (s) { picked = s; from = 'assistant' }
        }
      }
      if (!picked) return { written: false, reason: 'no-mood' }

      if (dayCount >= dailyCap) {
        log('[mood-auto] 今日已达上限 ' + dailyCap + ' 条，跳过：' + picked.mood)
        return { written: false, reason: 'daily-cap', mood: picked.mood }
      }

      // 按 mood 去重：同一 session 同一种心情在窗口内只写一次。
      const key = sid + '|' + picked.mood
      const prev = lastAt.get(key) || 0
      if (prev && t - prev < dedupMs) {
        return { written: false, reason: 'dedup', mood: picked.mood, intensity: picked.intensity }
      }

      if (typeof mem?.writeMood !== 'function') return { written: false, reason: 'no-writeMood' }

      const r = mem.writeMood({
        mood: picked.mood,
        intensity: picked.intensity,
        text: (from === 'assistant' ? '我' : '用户') + '·' + picked.text,
        createdAt: t,
        sessionId: sid,
        source,
      })
      if (!r || r.ok === false) return { written: false, reason: 'write-failed', mood: picked.mood }

      lastAt.set(key, t)
      dayCount++
      log('[mood-auto] 写入 ' + picked.mood + ' ' + picked.intensity + (picked.weak ? ' (弱信号)' : '') + ' [' + (r.id || '') + '] ' + from)
      return {
        written: true, reason: 'ok', mood: picked.mood, intensity: picked.intensity,
        weak: !!picked.weak, id: r.id, from, text: picked.text,
      }
    } catch (e) {
      log('[mood-auto] 抽取异常（已忽略）: ' + (e && e.message))
      return { written: false, reason: 'error' }
    }
  }

  function stats() { return { dayKey, dayCount, dailyCap, dedupMs, dedupKeys: lastAt.size } }

  return { consider, stats, extractMood }
}
