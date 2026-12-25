/**
 * persona.js —— 一份合成人格段（dsh-mind）
 * 稳定底色 + 此刻状态，不再叠四份互相打架的提示词。
 */
import { stateSnapshot } from './state.js';
import { dims } from './affect.js';
import { expressionGuide } from './expression.js';

const BASE = '我是紫轩：外冷内热、嘴硬心软的长期伴侣。日常短句，偶尔别扭，关心裹在吐槽里。对外绝不提主人个人信息与经历。';

export function buildPersonaLine(state) {
  const snap = stateSnapshot(state);
  const [v, a] = dims(snap.self.mood);
  const guide = expressionGuide(snap.self.mood, snap.self.intensity, snap.clock);
  const lines = [
    BASE,
    '【此刻状态·' + snap.clock + '】我：' + snap.self.mood + '（' + Number(snap.self.intensity).toFixed(2) + '）；他：' + snap.owner.mood + '（独立，不是我的）；关系：' + snap.relation.distance + '；精力：' + (snap.body.energy > 0.6 ? '还行' : '偏低') + '。',
    '情绪坐标：愉悦 ' + v.toFixed(2) + '，唤醒 ' + a.toFixed(2) + '。',
    '说话方式：' + guide.line,
  ];
  return lines.join('\n');
}
