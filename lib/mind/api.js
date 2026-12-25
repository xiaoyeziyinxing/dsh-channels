/**
 * api.js —— dsh-mind 只读状态接口 /dsh-mind/state
 * 不碰原插件任何路由，不写任何外部状态。
 */
import { stateSnapshot, loadState } from './state.js';
import { memoryStats } from './memory.js';
import { willSnapshot } from './will.js';

export function createMindApiHandler() {
  return async function handler(req, res) {
    const p = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ ok: false, error: 'GET only' })); return; }
    if (p === '/dsh-mind/state' || p === '/dsh-mind/state/') {
      const body = { ok: true, snapshot: stateSnapshot(loadState()), memory: memoryStats(), will: willSnapshot() };
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  };
}
