// log.ts — 脱敏日志（纯逻辑）：不记路径、URL 全文、文字内容、堆栈
export interface LogEntry { ts: string; event: string; detail?: Record<string, string | number | boolean> }

const SAFE_KEYS = new Set(["reason", "state", "code", "shownMs", "count", "kind", "source", "mode", "len"]);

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

/** 连续熔断判定：最近 3 次启动中 >=2 次熔断 → 自动安全模式。 */
export function shouldAutoSafe(recentOutcomes: string[]): boolean {
  const last3 = recentOutcomes.slice(-3);
  return last3.filter((o) => o === "circuit-break").length >= 2;
}
