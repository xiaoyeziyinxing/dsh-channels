/**
 * 出站身份闸的**受保护 ID 收集**（跨平台出站共用）。
 *
 * 为什么从插件搬到 src：
 *   原来 `collectProtectedIdentities()` 只住在插件侧（B站 动态/评论 的 CLI 用它）。
 *   QQ 空间说说也要用同一道闸——它也是**出站面**，同样不能把主人和别人的号递出去。
 *   两个进程（桥接 / 插件工具）要同一份判定，就不能各写一份：
 *   插件 → src 是仓库既定的依赖方向（FOLDER_MAP：插件通过相对路径直接引用 src/*.js），
 *   所以逻辑放 src、插件改成委托，B站那边的行为完全不变。
 *
 * 受保护的东西（只认这些，避免误伤普通数字）：
 *   · 主人：合体层 `admin.qq` / `admin.biliMid`、`bili.config.json` 的 `owner.mid`；
 *   · 别人：`alignments.json` 里每个 link 的各平台 id（QQ 号 / B站 mid / 贴吧 uid）；
 *   · 任何「QQ / 群号 + 数字」形态（即使不在名单里，那也是在往外递联系方式）。
 * 明确**不拦**：她自己的 B站 mid（公开资料）、昵称（会撞、误伤成本高）、普通数字。
 */
import fs from 'node:fs';
import path from 'node:path';

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/**
 * 收集「不许出现在出站文本里」的 ID。
 *
 * @param {object} options
 * @param {string} options.surfcoreDir 运行时数据目录（默认 ~/.dsh/surfcore）
 * @param {string[]} options.extraConfigFiles 额外的 config.json 来源（桥接把仓库根的也喂进来，
 *        免得「插件认得主人、桥接不认」这种两边口径漂移）
 * @returns {string[]}
 */
export function collectProtectedIdentities({ surfcoreDir, extraConfigFiles = [] } = {}) {
  const dir = surfcoreDir || path.join(process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh'), 'surfcore');
  const ids = new Set();
  let selfMid = '';

  const add = (value) => {
    const s = String(value ?? '').trim();
    if (!/^\d{4,15}$/.test(s) || s === selfMid) return;
    ids.add(s);
  };

  // 先读 bili.config.json：self.mid 是「她自己」，不能被当成受保护对象。
  const bili = readJson(path.join(dir, 'bili.config.json'), {}) ?? {};
  const self = bili && typeof bili.self === 'object' && bili.self ? bili.self : {};
  selfMid = String(self.mid ?? '').trim();

  const owner = bili && typeof bili.owner === 'object' && bili.owner ? bili.owner : {};
  add(owner.mid);

  const configs = [
    readJson(path.join(dir, 'config.json'), {}) ?? {},
    ...extraConfigFiles.map((file) => readJson(file, {}) ?? {}),
  ];
  for (const unified of configs) {
    const admin = unified && typeof unified.admin === 'object' && unified.admin ? unified.admin : {};
    add(admin.qq);
    add(admin.biliMid);
  }

  const align = readJson(path.join(dir, 'alignments.json'), {}) ?? {};
  for (const link of Array.isArray(align.links) ? align.links : []) {
    const identities = link && typeof link.identities === 'object' ? link.identities : {};
    for (const identity of Object.values(identities)) add(identity && identity.id);
  }
  return [...ids];
}
