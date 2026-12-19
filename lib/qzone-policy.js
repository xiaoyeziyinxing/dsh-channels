/**
 * QQ 空间说说：可见性策略 + 发布闸（纯逻辑，不碰 I/O）。
 *
 * 为什么单独一个模块：
 *   止血的「该不该停」在 turn-guard.js，身份泄露的「要不要拦」在 identity-guard.js，
 *   这里管第三个问题——**这条说说给谁看、今天还能发几条、现在该不该发**。
 *   纯策略放一起，才能在没有桥接、没有 QQ、没有网络的情况下被单测钉住。
 *
 * ⚠️ 最要紧的一条：**SnowLuma 的 `send_qzone_msg` 默认 `ugc_right=1`（所有人可见）**。
 *   也就是说「不显式指定可见性」＝「公开发布」，不是「默认私密」。
 *   所以可见性必须由 SurfCore 强制指定，而且**白名单里永远不含公开面**。
 *
 * 可见性枚举（SnowLuma 2.4.2 实测，见 C:\SnowLuma\index.mjs 的 send_qzone_msg 定义）：
 *   1=所有人可见  4=好友可见  16=部分好友可见（需 target_uins）
 *   64=仅自己可见  128=部分好友不可见（需 target_uins）
 */

/** SnowLuma 的 ugc_right 枚举。 */
export const QZONE_UGC_RIGHTS = Object.freeze({
  all: 1,
  friends: 4,
  some: 16,
  self: 64,
  hidden: 128,
});

/**
 * SurfCore 允许的可见性白名单。
 *
 * **永远不含 `all`(1)**：公开面不可撤回，好友可能已经看到，而 QQ 登录态是
 * SnowLuma 与整个桥接的命根子——为一个「小功能」赌主业务不划算（OPT-003 §4）。
 * 16/128 需要 target_uins（点名可见/不可见），先不开放。
 */
export const QZONE_ALLOWED_RIGHTS = Object.freeze([
  QZONE_UGC_RIGHTS.friends,
  QZONE_UGC_RIGHTS.self,
]);

export const QZONE_DEFAULT_POLICY = Object.freeze({
  enabled: false,
  ugcRight: QZONE_UGC_RIGHTS.self,
  dailyMax: 1,
  quietStart: '23:30',
  quietEnd: '08:30',
  maxChars: 200,
});

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** "23:30" → 1410 分钟；格式不对返回 null。 */
export function parseQzoneClock(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * 把配置归一化成一份**安全**的策略。
 *
 * 认不出来的 ugc_right 一律收敛成「仅自己可见」：静默是主人显式要的效果，
 * 不能因为配置写错就意外公开发布（OPT-003 §6 风险表第一行）。
 * 收敛不是静默——`ugcRightClampedFrom` 会把原值带出来，由桥接写日志/暴露状态，
 * 让人知道「你以为公开了，其实被收敛成仅自己可见」。
 */
export function resolveQzonePolicy(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const requested = Number(input.ugcRight);
  const hasRequested = Number.isFinite(requested);
  const ugcRight = hasRequested && QZONE_ALLOWED_RIGHTS.includes(requested)
    ? requested
    : QZONE_UGC_RIGHTS.self;
  const quietStart = parseQzoneClock(input.quietStart);
  const quietEnd = parseQzoneClock(input.quietEnd);
  return {
    enabled: input.enabled === true,
    ugcRight,
    ugcRightClampedFrom: hasRequested && ugcRight !== requested ? requested : null,
    // dailyMax 三种含义（主人 2026-11-15 明确要求「不要做每日上限，让她想发就发」）：
    //   null      → **不限条数**（显式写 null）
    //   0         → 一条都不许（失败关闭；万一以后想拿额度当总开关用）
    //   N ≥ 1     → 每天最多 N 条
    //   字段缺失  → 默认 1（保守；功能本身默认 enabled:false，所以缺省部署不受影响）
    dailyMax: input.dailyMax === null
      ? null
      : clampInt(input.dailyMax, 0, 50, QZONE_DEFAULT_POLICY.dailyMax),
    quietStart: quietStart === null ? QZONE_DEFAULT_POLICY.quietStart : input.quietStart,
    quietEnd: quietEnd === null ? QZONE_DEFAULT_POLICY.quietEnd : input.quietEnd,
    maxChars: clampInt(input.maxChars, 1, 1000, QZONE_DEFAULT_POLICY.maxChars),
  };
}

/**
 * 现在是不是安静时段。
 *
 * 跨零点（23:30 → 08:30）要按「开始 > 结束」处理成两段，否则 02:00 会被判成不安静。
 */
export function isQzoneQuiet(policy, now = new Date()) {
  const start = parseQzoneClock(policy?.quietStart);
  const end = parseQzoneClock(policy?.quietEnd);
  if (start === null || end === null) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (start === end) return false;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

/**
 * 发布前的闸。返回 {ok:true, ugcRight} 或 {ok:false, code, error, hint}。
 *
 * 失败一律**带 code + 人话 + 下一步**（AGENTS §1.7）：调用方（MCP/桥接）
 * 把它原样回给模型，模型才能告诉主人「为什么没发出去、现在该点什么」。
 */
export function checkQzonePublish({ policy, publishedToday = 0, text, now = new Date() } = {}) {
  const p = policy && typeof policy === 'object' ? policy : resolveQzonePolicy({});
  if (!p.enabled) {
    return {
      ok: false,
      code: 'qzone.disabled',
      error: 'QQ 空间说说还没开启。',
      hint: '在设置里打开「QQ 空间说说」，或把 config.json 的 socialV2.qzone.enabled 设为 true 后重启桥接。',
    };
  }
  const content = String(text ?? '');
  if (!content.trim()) {
    return {
      ok: false,
      code: 'qzone.empty-content',
      error: '说说内容是空的。',
      hint: '写一句再发；纯空白的内容发出去也没有意义。',
    };
  }
  if (content.length > p.maxChars) {
    return {
      ok: false,
      code: 'qzone.content-too-long',
      error: `说说内容 ${content.length} 字，超过上限 ${p.maxChars} 字。`,
      hint: `把内容压到 ${p.maxChars} 字以内再发；QQ 空间说说的长度上限本来就在几百字。`,
    };
  }
  if (isQzoneQuiet(p, now)) {
    return {
      ok: false,
      code: 'qzone.quiet-hours',
      error: `现在是安静时段（${p.quietStart}–${p.quietEnd}），不发。`,
      hint: '安静时段是主人定的；确实要发就等时段过，或让主人在设置里改 quietStart/quietEnd。',
    };
  }
  const used = clampInt(publishedToday, 0, 9999, 0);
  // dailyMax === null ⇒ 不限条数（主人 2026-11-15 要求「想发就发」）。
  if (p.dailyMax !== null && used >= p.dailyMax) {
    return {
      ok: false,
      code: 'qzone.daily-limit',
      error: `今天已经发过 ${used} 条说说了（上限 ${p.dailyMax} 条）。`,
      hint: 'QQ 空间说说有频率闸（防止刷屏与风控）；明天再发，或让主人在设置里调高 dailyMax（写 null 就不限条数）。',
    };
  }
  return { ok: true, ugcRight: p.ugcRight };
}
