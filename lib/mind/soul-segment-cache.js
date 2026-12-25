/** 极简同步段缓存（避免依赖原插件文件） */
export function createSyncSegment({ name, ttlMs = 3000, log = () => {}, compute }) {
  let cached = '';
  let at = 0;
  let busy = false;
  function value() {
    if (Date.now() - at < ttlMs) return cached;
    if (!busy) {
      busy = true;
      Promise.resolve().then(() => compute()).then((v) => { cached = String(v || ''); at = Date.now(); })
        .catch((e) => { log(name + ' compute error: ' + String(e && e.message ? e.message : e)); })
        .finally(() => { busy = false; });
    }
    return cached;
  }
  value.warm = () => { Promise.resolve().then(() => compute()).then((v) => { cached = String(v || ''); at = Date.now(); }).catch(() => {}); };
  return value;
}
