// host/index.ts — Node 半体入口。apply 同步返回、绝不阻塞宿主；
// 路由退避重试注册（webServer 可能晚就绪），总时长上限 10 分钟后停并记日志，
// 定时器 unref，卸载释放。重试状态经 getRouteState 暴露给诊断页。
import { parseSafety } from "../core/safety.ts";
import { getRouteState, installRoutes, setRouteState } from "./routes.ts";
import { appendLog } from "./store.ts";

export const name = "dsh-bootscreen";
export const ROUTE_RETRY_DELAYS = [500, 1000, 2000, 4000, 8000, 15000];
export const ROUTE_RETRY_MAX_MS = 10 * 60 * 1000;
export { getRouteState };
export type { RouteState } from "./routes.ts";

export function routeRetryDelay(i: number): number {
  const idx = Math.max(0, Math.floor(i) || 0);
  return ROUTE_RETRY_DELAYS[Math.min(idx, ROUTE_RETRY_DELAYS.length - 1)];
}

export interface ApplyOptions {
  /** 重试总时长上限（默认 10 分钟；测试可注入小值）。 */
  maxRetryMs?: number;
  now?: () => number;
}

export function apply(ctx: any, options: ApplyOptions = {}) {
  // 同步仅解析 env 安全参数（微秒级）；禁用也注册 config/probe 供 client 获知与设置页恢复
  let safetyMode = "enabled";
  try { safetyMode = parseSafety({ env: process.env }).mode; } catch { /* 解析失败按启用+硬超时 */ }
  void appendLog("host-apply", { mode: safetyMode });

  const now = options.now ?? Date.now;
  const maxRetryMs = Number.isFinite(options.maxRetryMs) && (options.maxRetryMs as number) >= 0
    ? (options.maxRetryMs as number) : ROUTE_RETRY_MAX_MS;
  const startedAt = now();
  const deadlineAt = startedAt + maxRetryMs;
  const state = {
    registered: false, reason: undefined as string | undefined,
    dispose: undefined as (() => void) | undefined, timer: null as any, cancelled: false,
  };
  setRouteState({
    routesRegistered: false, reason: undefined, retrying: false,
    attempts: 0, startedAt, deadlineAt, lastAttemptAt: undefined, stopped: false,
  });

  const stopRetryTimeout = (): void => {
    state.reason = "ROUTE_RETRY_TIMEOUT";
    setRouteState({ routesRegistered: false, reason: state.reason, retrying: false, stopped: true });
    void appendLog("route-retry-timeout", { count: getRouteState().attempts });
  };

  const attempt = (i: number): void => {
    if (state.cancelled || state.registered) return;
    if (i > 0 && now() >= deadlineAt) { stopRetryTimeout(); return; }
    setRouteState({ attempts: i + 1, lastAttemptAt: now(), retrying: true });
    let result;
    try { result = installRoutes(ctx); } catch { result = { registered: false, reason: "REGISTER_FAILED" }; }
    state.registered = result.registered;
    state.reason = result.reason;
    state.dispose = result.dispose;
    if (result.registered || result.reason !== "NO_WEB_SERVER") {
      setRouteState({ routesRegistered: state.registered, reason: state.reason, retrying: false });
      return;
    }
    const remaining = deadlineAt - now();
    if (remaining <= 0) { stopRetryTimeout(); return; }
    setRouteState({ routesRegistered: false, reason: state.reason, retrying: true });
    state.timer = setTimeout(() => { state.timer = null; attempt(i + 1); }, Math.min(routeRetryDelay(i), remaining));
    state.timer?.unref?.();
  };
  try { attempt(0); } catch { /* 任何异常放行宿主 */ }
  try {
    if (typeof ctx?.effect === "function") {
      ctx.effect(() => () => {
        state.cancelled = true;
        if (state.timer) clearTimeout(state.timer);
        setRouteState({ retrying: false });
        try { state.dispose?.(); } catch { /* ignore */ }
      }, "bootscreen: routes");
    }
  } catch { /* ignore */ }
  return {
    get routesRegistered() { return state.registered; },
    get reason() { return state.reason; },
    get retrying() { return getRouteState().retrying; },
    getRouteState,
    safetyMode,
  };
}
