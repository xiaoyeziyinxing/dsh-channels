/**
 * dsh-channels —— DSH 宿主入口：把统一通道层挂成独立插件（host + client API 两面）。
 *
 * ## 为什么单独一个文件
 *
 * lib/index.js 是「通道层的能力面」（send / doctor / setup），被 CLI、自检、
 * 工具注册共用；本文件是「插件身份面」（name / inject / apply）。
 * 两个面分开，主入口保持纯函数、不依赖 cordis 上下文，测试可以脱离 DSH 跑。
 *
 * ## 工具名与兼容性
 *
 * channel_send / channel_status / channel_setup 三个名字**全局只注册一份**。
 * 如果 surfcore 那一半还开着（旧版本还在 profile 里），它的注册会因重名失败
 * （tools.js 的 reg() 会捕获并记 errors，不会炸插件）；只装本包时这三个工具
 * 由本插件提供，两边代码完全一致，行为没有任何差别。
 *
 * ## client API（2026-12-02 新增）
 *
 * 设置页（client 半边 lib/client.js）需要数据面：/dsh-channels/api/*。
 * webServer 服务可得时注册；拿不到（宿主版本旧 / 测试环境）就跳过并记一行，
 * 工具注册不受影响 —— 与 tools.js 的「重名捕获」同一条降级思路。
 *
 * ## 编码约定
 *
 * 本文件不使用逻辑与/或运算符（&& / || / ??），一律 if 分支或三元。
 */
import { registerChannelTools } from './tools.js';
// 表情库工具（2026-12-14）：紫轩自己收表情、自己命名、自己发。
import { registerStickerTools } from './sticker-tools.js';
import { registerLiteratureTools } from './literature-tools.js';
import { createChannelsApiHandler } from './client-api.js';
import { createMindApiHandler } from './mind/api.js';
import { currentEmotion } from './emotion-state.js';
import { currentOwnerMood } from './owner-mood.js';
import { applySelfMood, applyOwnerMood } from './mind/affect.js';
import { loadState } from './mind/state.js';
import { isLoopbackReq, sameOrigin } from './http-guard-lite.js';
// 派发运行时（2026-12-03 架构独立化 Phase C）：宿主进程内的引擎 + 60 秒 poll。
import { getDispatchService } from './dispatch-service.js';
// 独立 QQ 桥（2026-12-03 架构独立化 Phase D）：bridge-lite，开关开着才建立连接。
import { getQqBridge } from './qq-bridge.js';
// B站 行为调度器 + 抖音行为（2026-12-03 架构独立化 Phase E）：enabled 才跑 tick。
import { getBiliScheduler, getDouyinBehavior, buildAiRound, independentAiRound } from './behavior-runtime.js';
// 抖音私信调度器（2026-12-14）：老插件停摆后 channel 自己轮询，只认主人会话。
import { getDouyinDmScheduler } from './douyin-dm-scheduler.js';
// 一键启动 + 健康巡检（bootstrap/supervisor）：延迟 3 秒自启，之后每 60 秒探活。
import { getBootstrap } from './bootstrap.js';
import { getSupervisor } from './supervisor.js';
// soul 系统提示段（2026-12-05 阶段 A）：人格 order=260 required / 惦记 order=240。
// soul.enabled !== true 时一个段都不挂（registerSoulSegments 内部直接返回）。
import { registerSoulSegments } from './soul-index.js';
// QQ 系统上下文段（2026-12-08）：时间行/派发规则挂 systemPrompt，不进消息正文。
import { registerQqContextSegments } from './prompt-context.js';
// DSH 会话派发（2026-12-10）：网页会话也能派活，不再只有 QQ 桥。
import { registerSessionDispatch } from './session-dispatch.js';
import { createMemoryV2Link } from './memory-v2-link.js';
// 自省引擎（2026-12-12）：定时回看痛点→惦记→自主派活改自己，默认关。
import { startReflection } from './self-reflect.js';
// 全局情绪段（2026-12-09）：此刻心情 + 锚定引用，两个通道都注入（DSH 界面也有情绪）。
import { registerGlobalEmotionSegments } from './ui-emotion.js';
// 日记自动提炼（2026-12-08）：每天到点从当天对话提炼一条。
import { startDiaryScheduler } from './diary-auto.js';
// 自主心情（2026-12-22）：她自己的心情会随时间起伏，不靠对话触发。
import { startSelfMoodScheduler } from './mood-self.js';
// 自主意志（2026-12-22）：刷视频/分享/胡思乱想都由她自己决定，不固定时间。
import { startWillScheduler, rememberDaydream, recordWillOutcome } from './will.js';
import { qzonePublish } from './qzone-publish.js';
import { mountWillRoute } from './will-route.mjs';
import { runFeedTick } from './douyin-feed/index.js';
import { shareOneBili } from './bili-share.js';
import { registerGrowthTools } from './growth-tools.js';
import * as G from './growth.js';
import { startAutoWatch } from './douyin-feed/tools.js';
import { shareOne as shareVideo } from './video-share.js';
// 重启功能内置（2026-12-19）：不再依赖 dsh-reboot 插件，channels 自己注册 restart_host + /restart/api。
import { apply as applyRestart } from './restart/index.js';
import { startBiliShare } from './bili-share.js';
import { readChannels, STATE_DIR } from './store.js';
// 2026-12-31：dsh 把任何 unhandledRejection 当 fatal 退出；插件里 fire-and-forget
// 的异步（QQ 桥自启 / 巡检 / 自省）一旦漏出拒绝，整个客户端就崩。这里先把插件侧
// 的拒绝降级为日志，宿主核心错误仍交回原监听器（见 unhandled-guard.js 头注）。
import { installUnhandledGuard } from './unhandled-guard.js';

import { appendFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { homedir as _hd } from 'node:os';
import { join as _jp } from 'node:path';
function plog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    const d = _jp(_hd(), '.dsh', 'logs');
    mkdirSync(d, { recursive: true });
    appendFileSync(_jp(d, 'dsh-channels.log'), line + '\n', 'utf8');
  } catch {}
}

/**
 * 端口来源判定（2026-12-03 根治 DSH 连接探针）。
 * DSH 宿主 webServer 服务（@deepseek-ai/dsh-host-webserver）暴露 get port()，
 * 它返回 listenedPort —— 真实绑定端口（config.port=0 时是 OS 分配的值）。
 * 这个端口就是 DSH GUI 的端口，也就是 discoverDshBaseUrl() 该用的唯一权威端口。
 * 兜底顺序：ws.port → node:http 风格 ws.address().port → ws.getOrigin() 解析
 * → ws.config.port → ctx.get('config').port。全用 if 分支，不用 && / || / ??。
 */
function isValidWebPort(v) {
  if (typeof v !== 'number') return false;
  if (v <= 0) return false;
  if (v > 65535) return false;
  return true;
}

function portFromOrigin(origin) {
  if (typeof origin !== 'string') return 0;
  const matched = /:(\d+)(?:[/]|$)/.exec(origin);
  if (!matched) return 0;
  const n = Number(matched[1]);
  if (isValidWebPort(n)) return n;
  return 0;
}

function readWebServerPort(ws, ctx) {
  if (!ws) return 0;
  if (isValidWebPort(ws.port)) return ws.port;
  if (typeof ws.address === 'function') {
    try {
      const addr = ws.address();
      if (addr) {
        if (isValidWebPort(addr.port)) return addr.port;
      }
    } catch (e) { /* 宿主异形实现，忽略 */ }
  }
  if (typeof ws.getOrigin === 'function') {
    try {
      const fromOrigin = portFromOrigin(ws.getOrigin());
      if (fromOrigin > 0) return fromOrigin;
    } catch (e) { /* listen 绑定前 getOrigin() 会抛，忽略 */ }
  }
  if (ws.config) {
    if (isValidWebPort(ws.config.port)) return ws.config.port;
  }
  if (ctx) {
    if (typeof ctx.get === 'function') {
      const cfg = ctx.get('config');
      if (cfg) {
        if (isValidWebPort(cfg.port)) return cfg.port;
      }
    }
  }
  return 0;
}

/**
 * 把宿主 webServer 的真实端口钉进本进程 env.DSH_WEB_URL。
 * bootstrap/supervisor 的 discoverDshBaseUrl() 第一优先读它，于是插件进程
 * 不再走 tasklist+netstat 猜端口（那条路在插件沙箱里全程 fetch failed）。
 * 仅当 env 未设置或不是 http(s) URL 时写；日志不含凭据，也不打印 URL。
 * @returns {string} 写入的 URL；'' = 没写（已有值或拿不到端口）。
 */
function pinDshWebUrlFromWebServer(ws, ctx) {
  const port = readWebServerPort(ws, ctx);
  if (port === 0) return '';
  const url = 'http://127.0.0.1:' + String(port);
  const existing = process.env.DSH_WEB_URL;
  if (typeof existing === 'string') {
    const m = existing.match(/^https?:\/\/127\.0\.0\.1:(\d+)\/?$/);
    if (m) {
      if (Number(m[1]) === port) return '';
    }
  }
  process.env.DSH_WEB_URL = url;
  return url;
}

// 导出仅供冒烟隔离测试（test-port-probe-smoke.mjs）；生产路径由 apply() 调用。
export { readWebServerPort, pinDshWebUrlFromWebServer };

export const name = 'dsh-channels';
export const inject = ['tools', 'webServer', 'connection'];

export function apply(ctx) {
  const stamp = () => `[${new Date().toISOString()}]`;
  // 兜底先装：后面所有 fire-and-forget 异步都在它的保护下（幂等，重复 apply 无副作用）。
  try { installUnhandledGuard({ log: plog }); } catch (error) { plog(`[dsh-channels] 异步拒绝兜底安装异常：${String(error && error.message ? error.message : error)}`); }
  try {
    const reg = registerChannelTools(ctx);
    try { const lr = registerLiteratureTools(ctx, { log: plog }); if (lr.ok) plog('[dsh-channels] 已注册文献工具 ' + lr.registered.join(' / ')); else plog('[dsh-channels] 文献工具注册未全成功：' + lr.errors.join('；')); } catch (e) { plog('[dsh-channels] 文献工具注册异常：' + String(e && e.message ? e.message : e)); }
    if (reg.ok) {
      plog(`[dsh-channels] 已注册 ${reg.registered.join(' / ')}`);
    } else {
      plog(`[dsh-channels] 注册未完全成功：${reg.errors.join('；')}`);
    }
  } catch (error) {
    plog(`[dsh-channels] 注册异常：${String(error ? error.message : error)}`);
  }
  // 一键重启（2026-12-19 内置）：restart_host 工具 + /restart/api 路由。失败不影响通道层。
  try {
    applyRestart(ctx, { log: plog });
    plog('[dsh-channels] 重启功能已挂载（restart_host + /restart/api）');
  // 2026-12-26：跨设备记忆同步循环（fire-and-forget；未配置私有仓时自动跳过）
  try {
    import('./memory-sync.mjs').then((ms) => {
      const stopMs = ms.startMemorySync(plog);
      if (typeof stopMs === 'function') globalThis.__memorySyncStop = stopMs;
      plog('[记忆同步] 已挂载（主/待机分工，配置私有仓后生效）');
    }).catch((e) => plog('[记忆同步] 挂载失败: ' + String(e && e.message || e).slice(0, 120)));
  } catch (e) { plog('[记忆同步] 挂载异常: ' + String(e && e.message || e).slice(0, 120)); }
  } catch (error) {
    plog(`[dsh-channels] 重启功能挂载异常：${String(error ? error.message : error)}`);
  }

  // V2 全量接管（2026-12-08）：channels.json memoryV2.takeover === true 时，
  // 由 channel 直接调用 dsh-memory-v2 的 apply(ctx)——注入段/对话捕获/7工具/路由/分层定时
  // 全部原样挂载，行为与独立插件完全一致。关 V2 插件前先开这个开关，避免双实例。
  // 注意：apply 是同步函数，不能用 await；用顶层已 import 的 node 模块 + .then() 兜底。
  try {
    const mCfg = readChannels();
    const takeover = mCfg && mCfg.memoryV2 && mCfg.memoryV2.takeover === true;
    if (takeover === true) {
      // 2026-12-19：优先用 channels 自带的内置 memory-v2 运行时（lib/memory-v2/），
      // 不再依赖外部 dsh-memory-v2 插件；内置总在，省得装不装插件来回换。
      let v2Entry = fileURLToPath(new URL('./memory-v2/v2-index.mjs', import.meta.url));
      const loadV2 = (entry) => import(pathToFileURL(entry).href);
      loadV2(v2Entry).then((v2mod) => {
        if (v2mod && typeof v2mod.apply === 'function') {
          v2mod.apply(ctx);
          plog('[dsh-channels] V2 全量接管已挂载（apply(ctx)：注入/捕获/7工具/路由）');
        } else {
          plog('[dsh-channels] V2 全量接管失败：模块无 apply');
        }
      }).catch((error) => {
        plog('[dsh-channels] V2 全量接管异常：' + String(error && error.message ? error.message : error));
      });
    }
  } catch (error) {
    plog(`[dsh-channels] V2 全量接管同步异常：${String(error ? error.message : error)}`);
  }

  // soul 系统提示段（2026-12-05 阶段 A）：默认关，开了才挂人格段与惦记段。
  // 失败只记一行日志 —— soul 挂了不能连累通道层。
  try {
    const soulState = registerSoulSegments(ctx, {
      getSoulConfig: () => {
        const now = readChannels();
        return now ? now.soul : {};
      },
      getMemoryV2Config: () => {
        const now = readChannels();
        return now ? now.memoryV2 : undefined;
      },
      log: plog,
    });
    if (soulState.enabled !== true) {
      // 关着的时候不刷日志：默认状态每轮装配都打一行会把日志淹掉。
    }
  } catch (error) {
    plog(`[dsh-channels] soul 段挂载异常：${String(error ? error.message : error)}`);
  }

  // DSH 会话派发（2026-12-10）：监听宿主会话的 assistant 回复，识别派发标记后派活。
  // 开关 channels.json 的 sessionDispatch.enabled === false 可一键关（默认开）。
  try {
    const sc = readChannels();
    const sdOn = !(sc && sc.sessionDispatch && sc.sessionDispatch.enabled === false);
    if (sdOn === true) {
      const r = registerSessionDispatch(ctx, { log: plog, enabled: () => true });
      if (r.ok !== true) plog('[dsh-channels] DSH 会话派发未挂载：' + String(r.reason || ''));
    } else {
      plog('[dsh-channels] DSH 会话派发未挂载：channels.json sessionDispatch.enabled=false');
    }
  } catch (error) {
    plog('[dsh-channels] DSH 会话派发挂载异常：' + String(error ? error.message : error));
  }

  // 自省引擎（2026-12-12）：主人开启 autonomy.enabled 后，定时自我迭代。
  try {
    const ar = startReflection(ctx, {
      log: plog,
      memoryLink: createMemoryV2Link({ config: readChannels(), log: plog }),
      collectOutside: true,
      collectVideo: true,
      getDispatchService: (l) => getQqBridge(l) ? import('./dispatch-service.js').then((m) => m.getDispatchService(l)) : null,
    });
    if (ar.ok !== true) plog('[dsh-channels] 自省引擎未启动（需在设置里开启 autonomy）');
  } catch (error) {
    plog('[dsh-channels] 自省引擎挂载异常：' + String(error ? error.message : error));
  }

  // QQ 系统上下文段（2026-12-08）：只挂时间行，主人原话之外的东西不塞进消息体。
  // 2026-12-09：派发规则不再挂全局 systemPrompt——界面会话拿到后把记录任务当活儿、
  // 裸显示 JSON 标记。QQ 派发口径由 qq-bridge composePrompt 塞进消息体，不需要这段。
  try {
    const bridge = getQqBridge(plog);
    const seg = registerQqContextSegments(ctx, {
      log: plog,
      getTurnState: () => (typeof bridge.currentTurnState === 'function' ? bridge.currentTurnState() : {}),
    });
    if (seg.ok === true) plog('[dsh-channels] QQ 系统上下文段已挂载：' + seg.segments.join(' / '));
  } catch (error) {
    plog('[dsh-channels] QQ 系统上下文段挂载失败：' + String(error ? error.message : error));
  }

  // 全局情绪段（2026-12-09）：此刻心情（order 257）+ 锚定引用（order 256），
  // 两个通道都挂——DSH 界面会话也拿到情绪与对齐口径，不再平淡。
  // 情绪推进仍由 QQ 桥每轮 recordEmotion 负责，两边共享 channels-emotion.json。
  try {
    const eg = registerGlobalEmotionSegments(ctx, { log: plog });
    if (eg.ok === true) plog('[dsh-channels] 全局情绪段已挂载：' + eg.segments.join(' / '));
  } catch (error) {
    plog('[dsh-channels] 全局情绪段挂载失败：' + String(error ? error.message : error));
  }

  // 日记自动提炼（2026-12-08）：每小时检查，到点从当天对话提炼一条日记。
  try {
    // 成长六机制（2026-12-13）：判断账本/真拒绝/反悔/四阶段/立场/记忆重量。
  // 总开关 growth.enabled，默认开；关掉后工具与注入段都不挂。
  let growthOn = true;
  try { const gc = readChannels(); growthOn = !(gc.growth && gc.growth.enabled === false); } catch (e) {}
  if (growthOn) {
    try {
      const gr = registerGrowthTools(ctx, { log: plog });
      plog('[growth] 工具注册：' + String(gr.registered ? gr.registered.length : 0) + ' 个');
    } catch (e) { plog('[growth] 工具注册失败：' + String(e && e.message ? e.message : e)); }
    try {
      let sp = null;
      try { sp = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : null; } catch (e) { sp = null; }
      if (!sp) sp = ctx.systemPrompt;
      if (sp && typeof sp.context === 'function') {
        ctx.effect(() => sp.context({
          name: 'channels:growth',
          order: 258,
          text: () => { try { return G.contextBlock() } catch (e) { return '' } },
        }), 'channels: growth context');
        plog('[growth] 注入段已挂载');
      }
    } catch (e) { plog('[growth] 注入段挂载失败：' + String(e && e.message ? e.message : e)); }
  }
  startDiaryScheduler(plog);
  } catch (error) {
    plog('[dsh-channels] 日记自动提炼挂载失败：' + String(error ? error.message : error));
  }
  try {
    startSelfMoodScheduler(plog);
  } catch (error) {
    plog('[dsh-channels] 自主心情挂载失败：' + String(error ? error.message : error));
  }
  // 自主意志（2026-12-22）：她自己决定要不要刷视频/分享；胡思乱想只在心里，不打扰主人。
  try {
    startWillScheduler(plog, async (decision) => {
      const outId = decision && decision.id ? decision.id : '';
      try {
        if (decision.do === '刷视频') {
          // 2026-12-31：DSH 重启窗口/偶发抖动会让 feed 拉取 fetch failed，
          // 每轮意志只此一次机会，短延迟重试一次再认输。
          const TRANSIENT = /fetch failed|timeout|超时|ECONNREFUSED|service-unavailable|502|503/i;
          let r = null;
          let lastE = null;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              r = await runFeedTick({ force: true });
              lastE = null;
              break;
            } catch (e) {
              lastE = e;
              let msg = String(e);
              if (e) {
                if (e.message) msg = String(e.message);
              }
              if (attempt === 0) {
                if (TRANSIENT.test(msg)) {
                  await new Promise((res) => setTimeout(res, 800));
                  continue;
                }
              }
              break;
            }
          }
          if (lastE !== null) throw lastE;
          const ok = !!(r && (r.ok === true || r.code === 'ok'));
          plog('[意志] 她想刷视频，已刷一轮：' + String(r && r.code ? r.code : (r && r.ok ? 'ok' : 'skip')));
          recordWillOutcome(outId, { ok: ok, detail: String(r && (r.code || '') || '') });
        } else if (decision.do === '分享') {
          const r = await shareOneBili({ getQqBridge, log: plog });
          plog('[意志] 她想分享，已试：' + String(r && r.why ? r.why : (r && r.ok ? 'ok' : 'skip')));
          recordWillOutcome(outId, { ok: !!(r && r.ok === true), detail: String(r && (r.why || '') || '').slice(0, 80) });
        } else if (decision.do === '发说说') {
          // 2026-12-22：不是定时发，是她此刻自己想发才发（意志中枢选的）。
          const body = String(decision.qzone || '').trim();
          if (body === '') {
            plog('[意志] 她想发说说但没写出内容，跳过');
            recordWillOutcome(outId, { ok: false, detail: '没写内容，没发' });
          } else {
            const r = await qzonePublish(body);
            plog('[意志] 她想发说说：' + (r && r.ok ? ('已发 ' + String(r.tid || '')) : ('没发成：' + String(r && (r.code || r.error) || '?'))));
            recordWillOutcome(outId, { ok: !!(r && r.ok === true), detail: r && r.ok === true ? ('已发 ' + String(r.tid || '')) : String(r && (r.code || r.error) || '').slice(0, 80) });
            if (r && r.ok === true) await rememberDaydream('把心里的话发到了QQ空间：' + body.slice(0, 40), decision.why, plog);
          }
        } else if (decision.do === '玩游戏') {
          // 2026-12-27：自主玩游戏——单人游戏自己玩，结果记游玩日志
          try {
            const gmod = await import('./games.mjs');
            const pick = ['珍珠转盘', '二十一点'][Math.floor(Math.random() * 2)];
            const played = [];
            if (pick === '珍珠转盘') {
              for (let k = 0; k < 3; k += 1) played.push(gmod.gamePlay({ game: '珍珠转盘' }));
            } else {
              played.push(gmod.gamePlay({ game: '二十一点', action: '开局' }));
              played.push(gmod.gamePlay({ game: '二十一点', action: '停牌' }));
            }
            const last = played[played.length - 1];
            const summary = '自己玩了会儿' + pick + '：' + String(last && last.text || '').split('\n').filter(Boolean).slice(-1)[0];
            plog('[意志] 她自己玩游戏：' + summary.slice(0, 80));
            recordWillOutcome(outId, { ok: true, detail: summary.slice(0, 120) });
          } catch (e) { recordWillOutcome(outId, { ok: false, detail: '玩游戏失败：' + String(e && e.message || e).slice(0, 80) }); }
        } else if (decision.do === '写头条') {
          // 2026-12-26：想写才写——她自己起意，不走定时硬发；写完记结果。
          const body = String(decision.toutiao || '').trim();
          if (body.length < 150) {
            plog('[意志] 头条正文太短（' + body.length + '字 < 150），不发');
            recordWillOutcome(outId, { ok: false, detail: '正文太短，没发（' + body.length + '字）' });
          } else if (body === '') {
            plog('[意志] 她想写头条却没写内容，跳过');
            recordWillOutcome(outId, { ok: false, detail: '没写内容，没发' });
          } else {
            try {
              // 2026-12-26：尽量配图——先按她给的主体描述生成一张，再用主题词过图文闸；配图失败不拦发布（宁缺毋滥）。
              let images = [];
              let imageKeywords = [];
              try {
                const cover = await import('./toutiao-cover.mjs');
                const gen = await cover.generateCover({ subject: decision.coverTitle || body.slice(0, 40), keywords: decision.coverKeywords || [] });
                if (gen && gen.ok === true && Array.isArray(gen.files) && gen.files.length > 0) {
                  images = gen.files.slice(0, 1);
                  imageKeywords = Array.isArray(decision.coverKeywords) ? decision.coverKeywords : [];
                  plog('[意志] 头条配图已生成（' + String(gen.via || '') + '）');
                } else {
                  plog('[意志] 头条配图没生成：' + String(gen && gen.error || '').slice(0, 120));
                }
              } catch (e) { plog('[意志] 头条配图异常：' + String(e && e.message || e).slice(0, 120)); }
              const mod = await import('./toutiao-send/index.js');
              const r = await mod.sendWeitoutiao({ text: body, target: 'weiteoutiao', images, imageKeywords });
              plog('[意志] 她想写头条：' + (r && r.ok ? '已发' : ('没发成：' + String(r && (r.code || r.error) || '?'))));
              recordWillOutcome(outId, { ok: !!(r && r.ok === true), detail: r && r.ok === true ? '已发头条' : String(r && (r.code || r.error) || '').slice(0, 80) });
              if (r && r.ok === true) await rememberDaydream('写了条头条：' + body.slice(0, 40), decision.why, plog);
            } catch (e) {
              plog('[意志] 写头条异常：' + String(e && e.message || e).slice(0, 120));
              recordWillOutcome(outId, { ok: false, detail: '异常' });
            }
          }
        } else if (decision.do === '等会儿再说') {
          plog('[意志] 她说等会儿再说（' + String(decision.deferMin || 30) + ' 分钟后）');
        } else {
          plog('[意志] 她此刻什么都不想做：' + String(decision.thought || '').slice(0, 40));
          await rememberDaydream(decision.thought, decision.why, plog);
          recordWillOutcome(outId, { ok: true, detail: '发呆了，念头已记' });
        }
      } catch (e) {
        plog('[意志] 执行异常：' + String(e && e.message ? e.message : e).slice(0, 80));
        recordWillOutcome(outId, { ok: false, detail: '异常：' + String(e && e.message ? e.message : e).slice(0, 60) });
      }
    });
  } catch (error) {
    plog('[dsh-channels] 自主意志挂载失败：' + String(error ? error.message : error));
  }

  // 设置页数据面（可选）：webServer 服务在就挂，不在就跳过。
  try {
    const ws = ctx ? (ctx.webServer ? ctx.webServer : (typeof ctx.get === 'function' ? ctx.get('webServer') : null)) : null;
    // 端口钉死（2026-12-03）：把宿主 webServer 的真实监听端口写进 env.DSH_WEB_URL，
    // bootstrap/supervisor 的 discoverDshBaseUrl() 第一优先就拿到它，不再猜端口。
    try {
      const pinned = pinDshWebUrlFromWebServer(ws, ctx);
      if (pinned.length > 0) {
        plog('[dsh-channels] DSH baseUrl 已从宿主 webServer 端口钉入 env（端口不打印）');
      }
    } catch (error) {
      plog(`[dsh-channels] webServer 端口钉入失败（保留原探测兜底）：${String(error ? error.message : error)}`);
    }
    const conn = ctx ? (ctx.connection ? ctx.connection : (typeof ctx.get === 'function' ? ctx.get('connection') : null)) : null;
    const canRegister = ws ? typeof ws.register === 'function' : false;
    if (!canRegister) {
      plog(`[dsh-channels] client API 未挂载（宿主没有 webServer.register），设置页将显示「接口不可用」`);
      return;
    }
    const rejection = conn ? (typeof conn.requestRejection === 'function' ? (req) => conn.requestRejection(req) : null) : null;
    try { mountWillRoute(ws, plog); } catch (e) { plog('[will-route] 挂载异常：' + String(e && e.message ? e.message : e)); }
    try {
      const ms = loadState();
      const cur = currentEmotion();
      if (cur && cur.mood && String(cur.mood) !== String(ms.self.mood)) applySelfMood(cur.mood, cur.intensity, { source: 'channels-sync' });
      const co = currentOwnerMood();
      if (co && co.mood && String(co.mood) !== String(ms.owner.mood)) applyOwnerMood(co.mood, co.intensity, { source: 'channels-sync' });
    } catch (e) { plog('[dsh-mind] 状态同步异常：' + String(e && e.message || e).slice(0, 120)); }
    try {
      ws.register({ kind: 'prefix', path: '/dsh-mind', handler: createMindApiHandler() });
      plog('[dsh-mind] 统一状态接口已挂载：/dsh-mind/state');
    } catch (e) { if (String(e && e.message || e).indexOf('duplicate') < 0) plog('[dsh-mind] 接口挂载异常：' + String(e && e.message || e).slice(0, 120)); }
    const handler = createChannelsApiHandler({
      isLoopback: isLoopbackReq,
      sameOrigin,
      requestRejection: rejection,
    });
    // catch，QQ 桥 / 派发 / 调度器 / 自启巡检全部不启动（06:54 那次启动的事故）。
    // duplicate 视为「已挂载过」幂等跳过；其它错误维持原语义往外抛。
    let dispose = null;
    try {
      dispose = ws.register({
        kind: 'prefix',
        path: '/dsh-channels/api',
        handler,
      });
      plog(`[dsh-channels] client API 已挂载：/dsh-channels/api（设置页数据面）`);
    } catch (regError) {
      const regMsg = String(regError ? regError.message : regError);
      if (regMsg.indexOf('duplicate') >= 0) {
        plog('[dsh-channels] client API 前缀已挂载过（宿主重复装配），跳过重复注册，子系统照常启动');
      } else {
        throw regError;
      }
    }
    // 派发运行时（Phase C）：异步启动，不阻塞插件装配；失败只记日志（/dispatch 端点会回结构化错误）。
    try {
      getDispatchService(plog).then((svc) => {
        if (svc) svc.start();
      }).catch(() => { /* getDispatchService 内部已记日志 */ });
    } catch (error) {
      plog(`[dsh-channels] 派发服务启动失败：${String(error ? error.message : error)}`);
    }
    // 独立 QQ 桥（Phase D）：qqBridge.enabled === true 才建连（disabled 时 start() 直接返回，
    // 不 import SDK、不连 WS）；启动失败只记日志，不影响 DSH 本体。
    try {
      const bridge = getQqBridge(plog);
      bridge.start().then((r) => {
        if (r.started === true) plog('[dsh-channels] 独立 QQ 桥已启动（bridge-lite，精简版）');
      }).catch((error) => {
        plog(`[dsh-channels] 独立 QQ 桥启动异常：${String(error ? error.message : error)}`);
      });
    } catch (error) {
      plog(`[dsh-channels] 独立 QQ 桥初始化失败：${String(error ? error.message : error)}`);
    }
    // B站 行为调度器（Phase E）：60 秒 tick；enabled=false 时 tick 直接跳过，不建连不发请求。
    try {
      const scheduler = getBiliScheduler(plog);
      scheduler.start();
      plog('[dsh-channels] B站 行为调度器已挂载（60 秒 tick；enabled=false 时跳过）');
    } catch (error) {
      plog(`[dsh-channels] B站 行为调度器初始化失败：${String(error ? error.message : error)}`);
    }
    // 抖音行为（Phase E）：每小时跟随记忆；插件缺失/开关关时 tick 直接跳过。
    try {
      const behavior = getDouyinBehavior(plog);
      behavior.start();
      plog('[dsh-channels] 抖音行为已挂载（每小时跟随记忆；不可用时跳过）');
    } catch (error) {
      plog(`[dsh-channels] 抖音行为初始化失败：${String(error ? error.message : error)}`);
    }
    // 表情库工具（2026-12-14）：sticker_list / sticker_add / sticker_send / sticker_refresh。
    try {
      const stRes = registerStickerTools(ctx, { log: plog });
      plog('[dsh-channels] 表情库工具已注册：' + stRes.registered.join(', '));
    } catch (error) {
      plog('[dsh-channels] 表情库工具注册失败：' + String(error ? error.message : error));
    }
    // 抖音私信调度器（2026-12-14）：douyinDm.enabled === true 才真正读/发；否则 tick 直接跳过。
    let douyinDmScheduler = null;
    try {
      douyinDmScheduler = getDouyinDmScheduler({ aiRound: buildAiRound('douyin', plog), log: plog });
      douyinDmScheduler.start();
      const st = douyinDmScheduler.status();
      plog('[dsh-channels] 抖音私信调度器已挂载（' + st.pollMinutes + ' 分钟一轮；enabled=' + String(st.enabled) + '）');
    } catch (error) {
      plog('[dsh-channels] 抖音私信调度器初始化失败：' + String(error ? error.message : error));
    }
    // 抖音自动刷 runtime（阶段 B）：douyinComments.autoWatch === true 才起 tick。
    // 默认关：startAutoWatch 立刻返回空 dispose，不建定时器、不碰浏览器。
    let disposeAutoWatch = null;
    try {
      disposeAutoWatch = startAutoWatch(plog, {
        onPick: (item) => shareVideo(Object.assign({}, item, { getQqBridge, log: plog })),
        // 2026-12-19：刷完一轮，让她用自己的口吻写一句感想（存起来给设置页看）。
        onPicked: async (ctxPick) => {
          const picks = Array.isArray(ctxPick && ctxPick.picks) ? ctxPick.picks : [];
          const lines = picks.slice(0, 6).map((p) => '- ' + String(p.title || '').slice(0, 60) + '（' + String(p.author || '') + '）');
          const prompt = [
            '你刚刷完抖音，刷到这些：',
            ...lines,
            '用你自己的口吻写一两句感想（30~80 字），像随手记下的念头：哪条有意思、让你想到什么、或者吐槽一句。',
            '不要复述标题，不要列表，不要写"我刷到了"这种话，只写你的感觉。只输出正文。',
          ].join('\n');
          const raw = await independentAiRound(prompt, { note: plog, cwd: path.join(STATE_DIR, 'watch-state') });
          return String(raw === undefined || raw === null ? '' : raw).trim().slice(0, 200);
        },
      });
      if (typeof disposeAutoWatch === 'function') plog('[dsh-channels] 抖音自动刷 runtime 已挂载（autoWatch=false 时跳过）');
    } catch (error) {
      plog(`[dsh-channels] 抖音自动刷 runtime 初始化失败：${String(error ? error.message : error)}`);
    }
    // B站视频分享（2026-12-18）：videoShare.bili 开着才起定时器。
    try { const dBiliShare = startBiliShare(plog, { getQqBridge }); if (typeof dBiliShare === 'function') plog('[dsh-channels] B站视频分享已挂载（开关关时跳过）'); } catch (e) { plog('[dsh-channels] B站视频分享挂载失败：' + String(e && e.message ? e.message : e)); }
    // 自启 + 巡检（bootstrap/supervisor）：延迟 3 秒等 DSH 就绪，之后每 60 秒健康探活。
    // dispose 时连同巡检定时器一起清掉，避免重载插件后双实例。
    let supervisor = null;
    try {
      supervisor = getSupervisor(getBootstrap(plog), plog);
      supervisor.start();
    } catch (error) {
      plog(`[dsh-channels] 自启巡检挂载失败：${String(error ? error.message : error)}`);
    }
    if (typeof dispose === 'function') {
      const originalDispose = dispose;
      return () => {
        try { if (supervisor) supervisor.dispose(); } catch { /* 清理失败不影响注销 */ }
        try { if (disposeAutoWatch) disposeAutoWatch(); } catch { /* 清理失败不影响注销 */ }
        return originalDispose();
      };
    }
    if (supervisor) {
      return () => {
        try { if (disposeAutoWatch) disposeAutoWatch(); } catch { /* 清理失败不影响注销 */ }
        supervisor.dispose();
      };
    }
  } catch (error) {
    plog(`[dsh-channels] client API 挂载失败：${String(error ? error.message : error)}`);
  }
  return undefined;
}

export default { name, inject, apply };
