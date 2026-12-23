// host/index.ts — Node 半体入口。apply 同步返回、绝不阻塞宿主；
// 路由退避重试注册（webServer 可能晚就绪），定时器 unref，卸载释放。
import { parseSafety } from "../core/safety.ts";
import { installRoutes } from "./routes.ts";
import { appendLog } from "./store.ts";

export const name = "dsh-bootscreen";
export const ROUTE_RETRY_DELAYS = [500, 1000, 2000, 4000, 8000, 15000];
export function routeRetryDelay(i: number): number {
  const idx = Math.max(0, Math.floor(i) || 0);
  return ROUTE_RETRY_DELAYS[Math.min(idx, ROUTE_RETRY_DELAYS.length - 1)];
}

export function apply(ctx: any) {
  // 同步仅解析 env 安全参数（微秒级）；禁用也注册 config/probe 供 client 获知与设置页恢复
  let safetyMode = "enabled";
  try { safetyMode = parseSafety({ env: process.env }).mode; } catch { /* 解析失败按启用+硬超时 */ }
  void appendLog("host-apply", { mode: safetyMode });

  const state = { registered: false, reason: undefined as string | undefined, dispose: undefined as (() => void) | undefined, timer: null as any, cancelled: false };
  const attempt = (i: number): void => {
    if (state.cancelled || state.registered) return;
    let result;
    try { result = installRoutes(ctx); } catch { result = { registered: false, reason: "REGISTER_FAILED" }; }
    state.registered = result.registered;
    state.reason = result.reason;
    state.dispose = result.dispose;
    if (result.registered || result.reason !== "NO_WEB_SERVER") return;
    state.timer = setTimeout(() => { state.timer = null; attempt(i + 1); }, routeRetryDelay(i));
    state.timer?.unref?.();
  };
  try { attempt(0); } catch { /* 任何异常放行宿主 */ }
  try {
    if (typeof ctx?.effect === "function") {
      ctx.effect(() => () => {
        state.cancelled = true;
        if (state.timer) clearTimeout(state.timer);
        try { state.dispose?.(); } catch { /* ignore */ }
      }, "bootscreen: routes");
    }
  } catch { /* ignore */ }
  return { get routesRegistered() { return state.registered; }, get reason() { return state.reason; }, safetyMode };
}
