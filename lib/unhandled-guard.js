/**
 * dsh-channels —— 插件侧 unhandledRejection 兜底（2026-12-31）。
 *
 * ## 为什么需要
 * dsh 宿主在启动期装了 installFailLoud：`process.on('unhandledRejection')` 里
 * 直接写一行 `dsh: fatal load failure: <err>` 然后 `process.exit(1)`。
 * 这个监听器整个进程生命周期都不摘（只在正常 teardown 时 uninstall）。
 *
 * 结果：插件里任何一个「fire-and-forget」异步（`void tick()`、没人接的
 * `client.connect()`、定时器里的异步任务）只要漏出一个拒绝，整个 DSH 客户端
 * 就会弹「应用无法启动或已意外停止」，看起来像插件把宿主搞崩了。
 * 实际事故：QQ 桥自启时 SnowLuma 网关没开 → `SnowLuma WebSocket closed before opening`
 * → 宿主退出（crash-2026-12-31T04-37-25Z）。
 *
 * ## 做什么
 * 把 dsh 的致命监听器包一层：**只**降级「堆栈落在插件目录里」的拒绝为日志，
 * 其余（宿主核心 / node 内部 / 未知来源）原样交回原监听器，dsh 该退还是退。
 * 这样既不掩盖真故障，也不再让插件的一颗异步子弹打穿宿主。
 *
 * ## 约定
 * 不吞凭据：日志前统一洗 access_token / token= 等形态。
 * 幂等：重复安装无副作用（用 globalThis 上的标记去重）。
 */

const GUARD_MARK = Symbol.for('dsh-channels.unhandled-guard');

function shortError(error) {
  try {
    if (error && typeof error === 'object') {
      const text = String(error.stack ? error.stack : (error.message ? error.message : error));
      return text;
    }
    return String(error);
  } catch {
    return '无法读取的拒绝原因';
  }
}

/** 洗掉 URL/配置里的令牌形态，日志只留键名。 */
function redact(text) {
  return String(text ? text : '')
    .replace(/(access[_-]?token|token|cookie|secret|password)(\s*[=:]\s*)[^\s&,;，；)]+/gi, '$1$2********')
    .replace(/([?&](access_token|token)=)[^&\s]+/gi, '$1********');
}

/** 默认判定：堆栈落在本插件 checkout / profile 插件目录里才算插件侧错误。 */
function defaultRoots() {
  const roots = [];
  try {
    // 本文件位于 <surfcore>/plugins/dsh-channels/lib/ → 上溯三级 = <surfcore>
    const here = new URL('../../../', import.meta.url);
    const path = decodeURIComponent(here.pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\');
    roots.push(path.replace(/\\+$/, ''));
  } catch { /* 拿不到就只靠下面两条 */ }
  roots.push('\\.dsh\\profiles\\');
  roots.push('\\.dsh\\surfcore');
  roots.push('\\deepseek-harness\\default-workspace');
  return roots;
}

/** 堆栈里是 file:///…/ 的正斜杠，roots 是 Windows 反斜杠：统一成小写正斜杠再比。 */
function normalizePathLike(text) {
  return String(text ? text : '').replace(/\\/g, '/').toLowerCase();
}

function originatesFromPlugins(error, roots) {
  const raw = String(shortError(error));
  if (!raw) return false;
  const text = normalizePathLike(raw);
  for (let i = 0; i < roots.length; i += 1) {
    const root = normalizePathLike(roots[i]).replace(/\/+$/, '');
    if (!root) continue;
    if (text.indexOf(root) >= 0) return true;
  }
  return false;
}

/**
 * 安装兜底。
 * @param {object} opts { log?, roots? }
 * @returns {{ installed: boolean, replaced: number, roots: string[] }}
 */
export function installUnhandledGuard(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const note = typeof o.log === 'function' ? o.log : (m) => { try { console.log(m); } catch { /* 日志失败不影响 */ } };
  const roots = Array.isArray(o.roots) && o.roots.length > 0 ? o.roots.map(String) : defaultRoots();

  const already = Boolean(globalThis[GUARD_MARK]);
  if (already) return { installed: true, replaced: 0, roots };

  let originals = [];
  try {
    originals = process.listeners('unhandledRejection').slice();
  } catch { originals = []; }

  const guarded = function guardedRejection(reason, promise) {
    if (originatesFromPlugins(reason, roots)) {
      const detail = redact(shortError(reason)).slice(0, 400).replace(/\n/g, ' | ');
      note(`[dsh-channels] 已拦截插件内未处理的异步拒绝（宿主继续运行）：${detail}`);
      return;
    }
    for (let i = 0; i < originals.length; i += 1) {
      const fn = originals[i];
      if (typeof fn !== 'function') continue;
      try { fn.call(process, reason, promise); } catch { /* 原监听器自己炸了也不该连带我们 */ }
    }
  };
  guarded[GUARD_MARK] = true;

  try {
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', guarded);
    globalThis[GUARD_MARK] = { roots, originals };
  } catch (error) {
    note(`[dsh-channels] unhandledRejection 兜底安装失败：${redact(shortError(error)).slice(0, 160)}`);
    return { installed: false, replaced: 0, roots };
  }
  note(`[dsh-channels] 已安装异步拒绝兜底（接管 ${originals.length} 个原监听器；范围 ${roots.length} 条路径）`);
  return { installed: true, replaced: originals.length, roots };
}

export default installUnhandledGuard;
