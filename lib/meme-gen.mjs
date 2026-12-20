/**
 * meme-gen.mjs —— 紫轩自己生成表情包（2026-12-20）
 * 走 MiniMax-H3-Image 国内端点；key 从 ~/.dsh/.credentials.yaml 的 refs.MINIMAX_API_KEY 读（取完即用，不落盘）。
 * 2026-12-20 改：先定形象 → 再图生图。
 *   基准形象图 qq-gen/zixuan-base.jpg（蓝紫双马尾 + 小鲸鱼身子 Q 版，白底无字）。
 *   每张表情走 /v1/images/edits 以基准图为参考，只改表情和文字，形象/画风不动。
 * 生成后下载到 douyin-stickers/qq-gen/，返回本地路径，供 QQ 桥当图片发。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const API_GEN = 'https://api.minimaxi.com/v1/images/generations';
const API_EDIT = 'https://api.minimaxi.com/v1/images/edits';
const OUT_DIR = path.join(HOME, '.dsh', 'surfcore', 'douyin-stickers', 'qq-gen');
// 2026-12-20 主人定稿的唯一基准形象：蓝发小鲸鱼少女「嘿嘿」那张（白底、无多余文字）
const BASE_IMG = path.join(OUT_DIR, 'zixuan-base.jpg');
const BASE_IMGS = fs.existsSync(BASE_IMG) ? [BASE_IMG] : [];
// 2026-12-20 主人定稿的女仆装参考图（深蓝白边女仆裙 + 白色花边头饰 + 小鲸鱼围裙）
const OUTFIT_MAID = path.join(OUT_DIR, 'outfit-maid.jpg');
// 2026-12-20 主人定稿的工作服参考图（白色卫衣/毛衣 + 小鲸鱼挂件 + 蓝紫长发，挥手「拜拜~」）
const OUTFIT_WORK = path.join(OUT_DIR, 'outfit-work.jpg');

function readKey() {
  const f = path.join(HOME, '.dsh', '.credentials.yaml');
  const t = fs.readFileSync(f, 'utf8');
  const m = /^\s*MINIMAX_API_KEY:\s*(\S+)\s*$/m.exec(t);
  return m ? m[1].trim() : '';
}

function extOf(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF') return '.webp';
  return '.png';
}

/**
 * 生成表情包。
 * @param {string} mood 情绪/主题词（如「无语」「开心」「撒娇」）
 * @param {string} [caption] 画面文字（1~6字），默认=mood
 * @returns {Promise<{ok:boolean,path?:string,error?:string}>}
 */
export async function generateMeme(mood, caption, outfit) {
  const key = readKey();
  if (!key) return { ok: false, error: '没有 MiniMax key' };
  const word = String(caption || mood || '嗯').slice(0, 8);
  const theme = String(mood || word).slice(0, 20);
  try {
    let payload;
    let api;
    // 有基准形象 → 图生图（形象不变，只换表情）；没有 → 退回文生图。
    // 2026-12-20 装扮多样：outfit 由紫轩自己选（如 女仆装/水手服/和服/毛衣/睡衣），不传则保持基准那身。
    const dress = String(outfit || '').trim().slice(0, 30);
    const dressLine = dress
      ? '，把衣服换成「' + dress + '」（衣服、帽子、发饰可以随装扮变化）'
      : '';
    // 尾巴：默认不画（半身表情包没必要露），只有明确说「全身」才允许
    const tailRule = /全身/.test(theme + word + dress)
      ? '，这是全身照，可以画一条小鲸鱼尾巴。'
      : '，这是半身/特写表情包，画面里不要出现尾巴、绝对不要画鲸鱼尾巴和尾鳍（尾巴只在全身照才画）。';
    const isMaid = /女仆/.test(dress);
    const isWork = /工作服|工装|上班/.test(dress);
    const refs = BASE_IMGS.slice();
    if (isMaid && fs.existsSync(OUTFIT_MAID)) refs.push(OUTFIT_MAID);
    else if (isWork && fs.existsSync(OUTFIT_WORK)) refs.push(OUTFIT_WORK);
    const outfitLine = isMaid
      ? '，衣服照第二张图的那身女仆装（深蓝女仆裙、白花边围裙与头饰）；身体比例调协调些：头别太大、身体不要太短小，头身比约 1:2.5，四肢自然'
      : (isWork ? '，衣服照第二张图的那身工作服（米白色宽松毛衣、领口蝴蝶结、胸前挂着小工牌、小鲸鱼背包）' : '');
    if (refs.length > 0) {
      api = API_EDIT;
      payload = {
        model: 'MiniMax-H3-Image',
        prompt: '以图中的蓝发少女为固定形象（蓝灰色长卷发、小鲸鱼发饰、Q版、深蓝描边），保持她的长相、发型、发色和画风完全一致。构图规则：Q版身体比例要协调自然（头身比适中，不要头大身小）。' + tailRule + dressLine + outfitLine + '，只把表情改成「' + theme + '」，并在画面上加简短中文文字「' + word + '」，纯白背景，简洁表情包风格',
        images: refs.map((f) => ({ image_url: 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64') })),
        size: '1024x1024',
        response_format: 'url',
      };
    } else {
      api = API_GEN;
      payload = {
        model: 'MiniMax-H3-Image',
        prompt: '一个蓝灰色长卷发、带小鲸鱼发饰的Q版少女，深蓝描边，半身构图不画尾巴，身体比例协调' + (dress ? '，穿' + dress : '') + '，表情：' + theme + '，画面上方配中文文字「' + word + '」，纯白背景，简洁表情包风格',
        size: '1024x1024',
        response_format: 'url',
      };
    }
    const res = await fetch(api, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
    const j = await res.json();
    const url = j && Array.isArray(j.data) && j.data[0] && j.data[0].url;
    if (!url) return { ok: false, error: '接口没返回图片' };
    const img = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length < 1000) return { ok: false, error: '图片太小' };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const name = 'gen-' + Date.now().toString(36) + '-' + word.replace(/[^\w\u4e00-\u9fa5]/g, '') + extOf(buf);
    const out = path.join(OUT_DIR, name);
    fs.writeFileSync(out, buf);
    return { ok: true, path: out };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e).slice(0, 120) };
  }
}
