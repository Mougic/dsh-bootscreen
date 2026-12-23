// readiness.ts — 就绪信号合并策略（纯逻辑）
// 强信号（host-event / dom-ready）任一到达即就绪；
// 中信号（route-probe / heartbeat）需连续确认，且（DOM 已有宿主内容 或 已展示满最短时长）。
export type ReadinessSignalKind = "host-event" | "dom-ready" | "route-probe" | "heartbeat";
export interface ReadinessSignal {
  kind: ReadinessSignalKind;
  check(): Promise<boolean>;
  subscribe(onReady: () => void): () => void;
}
export interface ReadinessPolicy {
  mediumConfirmCount: number;
  minShowMs: number;
}
export const DEFAULT_POLICY: ReadinessPolicy = { mediumConfirmCount: 2, minShowMs: 600 };

export class ReadinessMerger {
  private mediumStreak = 0;
  private done = false;
  private policy: ReadinessPolicy;
  constructor(policy: ReadinessPolicy = DEFAULT_POLICY) { this.policy = policy; }

  /** 喂入一次信号观测，返回是否判定就绪（只 true 一次）。 */
  observe(kind: ReadinessSignalKind, ok: boolean, ctx: { shownMs: number; domHasContent: boolean }): boolean {
    if (this.done) return false;
    if (!ok) { if (kind === "route-probe" || kind === "heartbeat") this.mediumStreak = 0; return false; }
    if (kind === "host-event" || kind === "dom-ready") { this.done = true; return true; }
    this.mediumStreak += 1;
    if (this.mediumStreak >= this.policy.mediumConfirmCount &&
        (ctx.domHasContent || ctx.shownMs >= this.policy.minShowMs)) {
      this.done = true; return true;
    }
    return false;
  }
  get isDone() { return this.done; }
  get streak() { return this.mediumStreak; }
}

/** 就绪早到时还需等多久才可淡出（最短展示防闪烁；用户跳过/硬上限/熔断不受此限）。 */
export function readyDelayMs(shownMs: number, minShowMs: number): number {
  return Math.max(0, minShowMs - shownMs);
}
