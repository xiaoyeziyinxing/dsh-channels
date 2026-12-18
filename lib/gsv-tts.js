/**
 * GPT-SoVITS 本地 TTS 适配（2026-12-18）。
 *
 * 与 Breeze 的差别：GSV 用「参考音频 = 音色」「aux_ref_audio_paths = 情绪」两条独立输入，
 * 情绪参考只影响语气、音色仍跟主参考走。
 *
 * 协议：POST {gsvUrl}/tts \u2192 200 wav 字节；失败 \u2192 JSON {message}。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_GSV_URL = 'http://127.0.0.1:9880';

/** 心情 \u2192 情绪参考音频文件名（voice-refs/emo/*.wav，由 breeze 预生成）。 */
const MOOD_EMO = {
  开心: 'happy.wav',
  满足: 'gentle.wav',
  平静: '',
  生气: 'angry.wav',
  无奈: 'tired.wav',
  疲惫: 'tired.wav',
  难过: 'wronged.wav',
  委屈: 'wronged.wav',
  感动: 'gentle.wav',
  想他: 'gentle.wav',
  傲娇: 'tsundere.wav',
  别扭: 'tsundere.wav',
  害羞: 'gentle.wav',
  撒娇: 'gentle.wav',
  粘人: 'gentle.wav',
  紧张: 'wronged.wav',
  哽咽: 'wronged.wav',
  敷衍: 'tired.wav',
  慵懒: 'tired.wav',
  神秘: '',
  冷静: '',
};

function homes() {
  const h = process.env.USERPROFILE ? process.env.USERPROFILE : os.homedir();
  const dsh = process.env.DSH_HOME ? process.env.DSH_HOME : path.join(h, '.dsh');
  return path.join(dsh, 'surfcore');
}

/** 插件自带参考音频包（assets/voice-refs）：新机器没有参考时用它兜底。 */
function assetsDir() {
  let here = '';
  try {
    here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    here = decodeURIComponent(here);
  } catch {
    here = '';
  }
  return here ? path.resolve(here, '..', 'assets', 'voice-refs') : '';
}

/** 把 assets/voice-refs 拷到 ~/.dsh/surfcore/voice-refs（只在目标缺文件时拷）。 */
export function ensureRefs() {
  const dst = path.join(homes(), 'voice-refs');
  const src = assetsDir();
  try {
    if (src) {
      if (!fs.existsSync(path.join(dst, 'liuying-ref2.wav'))) {
        fs.mkdirSync(dst, { recursive: true });
        if (fs.existsSync(path.join(src, 'liuying-ref2.wav'))) {
          fs.copyFileSync(path.join(src, 'liuying-ref2.wav'), path.join(dst, 'liuying-ref2.wav'));
          if (fs.existsSync(path.join(src, 'liuying-ref2.txt'))) {
            fs.copyFileSync(path.join(src, 'liuying-ref2.txt'), path.join(dst, 'liuying-ref2.txt'));
          }
        }
      }
      if (!fs.existsSync(path.join(dst, 'firefly-trained'))) {
      if (fs.existsSync(path.join(src, 'firefly'))) {
        fs.mkdirSync(path.join(dst, 'firefly-trained'), { recursive: true });
        for (const f of fs.readdirSync(path.join(src, 'firefly'))) {
          fs.copyFileSync(path.join(src, 'firefly', f), path.join(dst, 'firefly-trained', f));
        }
      }
    }
    if (!fs.existsSync(path.join(dst, 'clean'))) {
      if (fs.existsSync(path.join(src, 'clean.wav'))) {
        fs.mkdirSync(path.join(dst, 'clean'), { recursive: true });
        fs.copyFileSync(path.join(src, 'clean.wav'), path.join(dst, 'clean', 'clean.wav'));
        if (fs.existsSync(path.join(src, 'clean.txt'))) {
          fs.copyFileSync(path.join(src, 'clean.txt'), path.join(dst, 'clean', 'clean.txt'));
        }
      }
    }
    if (!fs.existsSync(path.join(dst, 'emo'))) {
        if (fs.existsSync(path.join(src, 'emo'))) {
          fs.mkdirSync(path.join(dst, 'emo'), { recursive: true });
          for (const f of fs.readdirSync(path.join(src, 'emo'))) {
            fs.copyFileSync(path.join(src, 'emo', f), path.join(dst, 'emo', f));
          }
        }
      }
    }
  } catch {
    /* 兜底失败不致命 */
  }
  return dst;
}

export function defaultGsvRef() {
  ensureRefs();
  return path.join(homes(), 'voice-refs', 'clean', 'clean.wav');
}

export function defaultGsvRefText() {
  ensureRefs();
  try {
    return fs.readFileSync(path.join(homes(), 'voice-refs', 'clean', 'clean.txt'), 'utf8').trim();
  } catch {
    try {
      return fs.readFileSync(path.join(assetsDir(), 'clean.txt'), 'utf8').trim();
    } catch {
      return '';
    }
  }
}

export function defaultGsvEmoDir() {
  ensureRefs();
  const dst = path.join(homes(), 'voice-refs', 'emo');
  try {
    if (fs.existsSync(dst)) return dst;
  } catch {}
  return path.join(assetsDir(), 'emo');
}

export function emoAudioForMood(mood, emoDir) {
  const m = String(mood === undefined || mood === null ? '' : mood).trim();
  const name = MOOD_EMO[m];
  if (!name || !emoDir) return '';
  const p = path.join(String(emoDir), name);
  try {
    if (fs.statSync(p).size > 44) return p;
  } catch {
    /* 找不到就当没有情绪 */
  }
  return '';
}

/**
 * 合成一段文字 \u2192 wav Buffer（带磁盘缓存）。
 * @returns {Promise<{ok:boolean, buf?:Buffer, path?:string, cached?:boolean, error?:string}>}
 */
export async function synthGsv(text, voiceCfg, mood) {
  const say = String(text === undefined || text === null ? '' : text).trim();
  if (!say) return { ok: false, error: 'text 不能为空' };
  const cfg = voiceCfg ? voiceCfg : {};
  const base = String(cfg.gsvUrl ? cfg.gsvUrl : DEFAULT_GSV_URL).replace(/\/+$/, '');
  const ref = String(cfg.gsvRef ? cfg.gsvRef : defaultGsvRef());
  const refText = String(cfg.gsvRefText ? cfg.gsvRefText : defaultGsvRefText());
  if (!ref || !fs.existsSync(ref)) return { ok: false, error: 'GSV 参考音频找不到：' + ref };
  // 2026-12-19：真流萤模型自带情绪，gsvEmoDir 显式为空时不用 aux 情绪参考（避免带偏音色）。
  const emoDir = cfg.gsvEmoDir === '' ? '' : String(cfg.gsvEmoDir ? cfg.gsvEmoDir : defaultGsvEmoDir());
  const emo = emoDir ? emoAudioForMood(mood, emoDir) : '';
  const outDir = String(cfg.outDir ? cfg.outDir : path.join(homes(), 'voice-tts'));
  try {
    fs.mkdirSync(outDir, { recursive: true });
  } catch {
    /* 缓存目录失败不影响合成 */
  }
  const key = crypto.createHash('sha1').update(JSON.stringify(['gsv', say, ref, emo, cfg.gsvRefText || ''])).digest('hex');
  const file = path.join(outDir, 'gsv-' + key + '.wav');
  try {
    if (fs.statSync(file).size > 44) {
      return { ok: true, buf: fs.readFileSync(file), path: file, cached: true };
    }
  } catch {
    /* 没缓存 */
  }
  const body = {
    text: say,
    text_lang: 'zh',
    ref_audio_path: ref,
    prompt_text: refText,
    prompt_lang: 'zh',
    media_type: 'wav',
    speed_factor: 1.0,
  };
  // 真流萤模型走默认推理参数；只有自定义模型才用这组温和参数。
  if (cfg.gsvTuned === true) {
    body.temperature = 0.7;
    body.top_k = 15;
    body.cfg_rate = 0.7;
  }
  if (emo) body.aux_ref_audio_paths = [emo];
  let res;
  try {
    res = await fetch(base + '/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(body), 'utf8'),
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 60000),
    });
  } catch (e) {
    return { ok: false, error: 'GSV 服务连不上：' + String(e && e.message ? e.message : e) };
  }
  if (res.ok !== true) {
    let d = 'HTTP ' + res.status;
    try { const j = await res.json(); if (j) d = String(j.message ? j.message : (j.detail ? j.detail : d)); } catch {}
    return { ok: false, error: 'GSV 合成失败：' + d.slice(0, 200) };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length <= 44) return { ok: false, error: 'GSV 返回了空音频' };
  try {
    fs.writeFileSync(file, buf);
  } catch {
    /* 写缓存失败只影响下次速度 */
  }
  return { ok: true, buf, path: file, cached: false };
}
