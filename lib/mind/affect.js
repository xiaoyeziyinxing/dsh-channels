/**
 * affect.js —— 情绪层（dsh-mind）
 * 评价维度：效价 V / 唤醒 A / 确定性 C / 归因 agency。
 * 关键约束：主人发言只更新 owner，不覆盖 self；self 有惯性，刺激只产生偏移。
 */
import { loadState, saveState, appendEvent } from './state.js';

const DIMS = {
  '开心': [0.8,0.6], '兴奋': [0.8,0.8], '满足': [0.7,0.3], '幸福': [0.9,0.6], '轻松': [0.6,0.2],
  '平静': [0.3,0.1], '慵懒': [0.3,0.1], '安心': [0.6,0.2], '温暖': [0.7,0.3], '惦记': [0.1,0.4],
  '想念': [-0.1,0.4], '傲娇': [0.1,0.5], '嘴硬': [0,0.4], '害羞': [0.3,0.5], '撒娇': [0.5,0.4],
  '好奇': [0.4,0.6], '期待': [0.5,0.5], '得意': [0.7,0.6], '感动': [0.7,0.5], '感激': [0.7,0.4],
  '生气': [-0.8,0.8], '烦躁': [-0.7,0.7], '炸毛': [-0.7,0.8], '吃醋': [-0.2,0.5], '委屈': [-0.6,0.5],
  '难过': [-0.7,0.5], '低落': [-0.6,0.2], '疲惫': [-0.4,0.2], '困倦': [-0.3,0.1], '无奈': [-0.4,0.3],
  '孤单': [-0.6,0.3], '心累': [-0.5,0.3], '嫌弃': [-0.4,0.5], '无聊': [-0.3,0.2], '愧疚': [-0.5,0.5],
};
export function dims(mood) { return DIMS[String(mood || '').trim()] || [0, 0.3]; }
export function distance(a, b) {
  const x = dims(a), y = dims(b);
  return Math.abs(x[0] - y[0]) * 0.75 + Math.abs(x[1] - y[1]) * 0.25;
}

/** 她的情绪：大幅跳变只偏移，不覆写；只有显式 self=true 才定调。 */
export function applySelfMood(mood, intensity, opts = {}) {
  const s = loadState();
  const prev = s.self;
  const delta = distance(prev.mood, mood);
  const elapsed = Date.now() - (s.affect.lastShiftAt || prev.at || 0);
  const direct = opts.direct === true;
  let next = prev;
  let damped = false;
  if (direct || !prev.mood || elapsed > 45 * 60 * 1000 || delta <= 0.45) {
    next = { mood, intensity: Number(intensity) || 0.5, at: Date.now(), source: opts.source || 'self' };
  } else if (prev.mood === mood) {
    next = { ...prev, intensity: Math.round((prev.intensity * 0.65 + (Number(intensity) || 0.5) * 0.35) * 100) / 100, at: Date.now() };
  } else {
    damped = true;
  }
  s.self = next;
  s.affect.prevMood = prev.mood;
  if (!damped) s.affect.lastShiftAt = Date.now();
  saveState(s);
  appendEvent('self-mood', { from: prev.mood, to: next.mood, damped, source: opts.source || 'self' });
  return { state: s, damped, mood: next.mood };
}

/** 主人情绪：独立通道，绝不触碰 self。 */
export function applyOwnerMood(mood, intensity, opts = {}) {
  const s = loadState();
  const prev = s.owner;
  s.owner = { mood, intensity: Number(intensity) || 0.5, at: Date.now(), source: opts.source || 'owner' };
  // 主人情绪可轻微牵动关系温度，但不直接改她的心情
  s.relation.lastInteractionAt = Date.now();
  saveState(s);
  appendEvent('owner-mood', { from: prev.mood, to: mood, source: opts.source || 'owner' });
  return { state: s, mood };
}
