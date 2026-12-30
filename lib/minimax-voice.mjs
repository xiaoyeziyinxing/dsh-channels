/**
 * minimax-voice.mjs —— MiniMax Speech-2.8 语音链路（快速复刻 + T2A 合成）。
 *
 * 用途：流萤音色经 MiniMax 快速复刻（voice_clone API）得到 voice_id，
 * 之后 T2A 合成接口用该 voice_id 出语音——替代/补充本机 Breeze/GSV。
 * Key 来源：~/.dsh/.credentials.yaml 的 refs.MINIMAX_API_KEY（国内站）。
 * 规矩：不用 && || ?.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const API_BASE = 'https://api.minimaxi.com/v1';

/** 从 credentials.yaml 的 refs 段读 MINIMAX_API_KEY（不落盘不打印）。 */
export function apiKey() {
  try {
    const text = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
    const m = /MINIMAX_API_KEY:\s*([^\s]+)/.exec(text);
    return m ? m[1] : '';
  } catch { return ''; }
}

/** 快速复刻：上传参考音频 → 得到 voice_id。refPath 是本地 wav/mp3 路径。 */
export async function voiceClone(refPath, voiceIdName) {
  const key = apiKey();
  if (key === '') throw new Error('minimax-voice: MINIMAX_API_KEY 未找到');
  const audio = fs.readFileSync(refPath).toString('base64');
  const res = await fetch(API_BASE + '/voice_clone', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      file: audio,
      file_format: path.extname(refPath).slice(1).toLowerCase(),
      voice_id: voiceIdName || 'zixuan-firefly',
    }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await res.json().catch(() => null);
  if (res.status !== 200 || (data && data.base_resp && data.base_resp.status_code !== 0)) {
    throw new Error('voice_clone 失败: ' + JSON.stringify(data).slice(0, 200));
  }
  return data;
}

/** T2A 合成：文本 → 语音（hex 编码音频返回）。model 可选 hd/turbo。 */
export async function t2a(text, voiceId, opts) {
  const key = apiKey();
  const o = opts || {};
  const res = await fetch(API_BASE + '/t2a_v2', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: o.model || 'speech-2.8-hd',
      text: String(text || ''),
      voice_setting: {
        voice_id: voiceId,
        speed: o.speed || 1.0,
        vol: o.vol || 1.0,
        pitch: o.pitch || 0,
        ...(o.emotion ? { emotion: o.emotion } : {}),
        ...(o.emotionScale ? { emotion_scale: o.emotionScale } : {}),
      },
      audio_setting: {
        sample_rate: 24000,
        format: 'mp3',
      },
      ...(o.languageBoost ? { language_boost: o.languageBoost } : {}),
    }),
    signal: AbortSignal.timeout(o.timeoutMs || 60000),
  });
  const data = await res.json().catch(() => null);
  if (res.status !== 200 || (data && data.base_resp && data.base_resp.status_code !== 0)) {
    throw new Error('t2a 失败: ' + JSON.stringify(data).slice(0, 200));
  }
  const hexAudio = data && data.data && data.data.audio;
  if (typeof hexAudio !== 'string') throw new Error('t2a: 响应缺 data.audio');
  return Buffer.from(hexAudio, 'hex');
}

/** 合成并保存到本地文件。返回文件路径。 */
export async function t2aToFile(text, voiceId, outPath, opts) {
  const buf = await t2a(text, voiceId, opts);
  fs.writeFileSync(outPath, buf);
  return outPath;
}
export default { voiceClone, t2a, t2aToFile, apiKey };
