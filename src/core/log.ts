// log.ts — 脱敏日志（纯逻辑）：不记路径、URL 全文、文字内容、堆栈
export interface LogEntry { ts: string; event: string; detail?: Record<string, string | number | boolean> }

// host 只允许域名（网络缓存日志脱敏口径：URL 只记域名，绝不记全文）
const SAFE_KEYS = new Set(["reason", "state", "code", "shownMs", "count", "kind", "source", "mode", "len", "host", "bytes", "suppressed"]);

export function sanitizeDetail(detail?: Record<string, unknown>): Record<string, string | number | boolean> | undefined {
  if (!detail) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(detail)) {
    if (!SAFE_KEYS.has(k)) continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.replace(/[^\w\-.:]/g, "").slice(0, 64);
  }
  return Object.keys(out).length ? out : undefined;
}

export function makeLog(event: string, detail?: Record<string, unknown>, now = new Date()): LogEntry {
  const cleanEvent = String(event).replace(/[^\w\-.:]/g, "").slice(0, 64) || "unknown";
  const d = sanitizeDetail(detail);
  return d ? { ts: now.toISOString(), event: cleanEvent, detail: d } : { ts: now.toISOString(), event: cleanEvent };
}

/**
 * 连续熔断判定：最近 3 次有效启动中 >=2 次 circuit-break → 自动安全模式。
 * hidden-skip（切后台/最小化终止）不计入也不占名额——后台启动不是故障，
 * 不能把用户推入自动安全模式；只有 circuit-break 计为熔断。
 */
export function shouldAutoSafe(recentOutcomes: string[]): boolean {
  const effective = recentOutcomes.filter((o) => o !== "hidden-skip");
  const last3 = effective.slice(-3);
  return last3.filter((o) => o === "circuit-break").length >= 2;
}

export interface LogThrottleResult { allow: boolean; suppressed: number }
export interface LogThrottle {
  /** 窗口内同事件只放行第一次，其余合并计数；窗口过后下一次放行并报告合并数。 */
  check(event: string, now?: number): LogThrottleResult;
  shouldLog(event: string, now?: number): boolean;
  suppressed(event: string): number;
  reset(event?: string): void;
}

/** 日志节流纯函数：同事件 windowMs 内合并（探活失败刷屏防护）。now 可注入便于单测。 */
export function createLogThrottle(windowMs = 10000): LogThrottle {
  const window = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 0;
  const state = new Map<string, { lastAllowed: number; suppressed: number }>();
  const check = (event: string, now = Date.now()): LogThrottleResult => {
    const key = String(event).slice(0, 128);
    const prev = state.get(key);
    if (!prev || now - prev.lastAllowed >= window) {
      const suppressed = prev ? prev.suppressed : 0;
      state.set(key, { lastAllowed: now, suppressed: 0 });
      return { allow: true, suppressed };
    }
    prev.suppressed += 1;
    return { allow: false, suppressed: prev.suppressed };
  };
  return {
    check,
    shouldLog: (event, now) => check(event, now).allow,
    suppressed: (event) => state.get(String(event).slice(0, 128))?.suppressed ?? 0,
    reset: (event) => { if (event === undefined) state.clear(); else state.delete(String(event).slice(0, 128)); },
  };
}
