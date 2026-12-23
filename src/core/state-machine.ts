// state-machine.ts — 启动过渡层状态机（纯逻辑）
// IDLE → LOADING → SHOWING → FADING_OUT → DESTROYED / SKIPPED / FAILED
// 终止类事件经单次闩锁：首个到达者抢占，后到者忽略；终态幂等。
export type BootState = "IDLE" | "LOADING" | "SHOWING" | "FADING_OUT" | "DESTROYED" | "SKIPPED" | "FAILED";
export type TerminateReason =
  | "ready" | "fallback-timeout" | "hard-limit" | "user-skip"
  | "circuit-break" | "disabled" | "safe-mode-skip" | "preview-stop" | "host-dispose";
export type BootEvent =
  | "start" | "first-frame" | "placeholder-timeout" | "fade-done" | "fade-timeout"
  | TerminateReason;

const TERMINAL: ReadonlySet<BootState> = new Set(["DESTROYED", "SKIPPED", "FAILED"]);
export const isTerminal = (s: BootState) => TERMINAL.has(s);

export class BootStateMachine {
  state: BootState = "IDLE";
  reason: TerminateReason | null = null;
  private latched = false;
  private destroyed = false;

  /** 返回是否发生了状态变化。非法/终态后事件一律忽略。 */
  dispatch(event: BootEvent): boolean {
    if (isTerminal(this.state)) return false;
    switch (event) {
      case "start":
        if (this.state !== "IDLE") return false;
        this.state = "LOADING"; return true;
      case "first-frame":
      case "placeholder-timeout":
        if (this.state !== "LOADING") return false;
        this.state = "SHOWING"; return true;
      case "fade-done":
      case "fade-timeout":
        if (this.state !== "FADING_OUT") return false;
        this.state = this.reason === "user-skip" || this.reason === "preview-stop" ? "SKIPPED" : "DESTROYED";
        return true;
      default:
        return this.terminate(event as TerminateReason);
    }
  }

  /** 终止入口（单次闩锁）。熔断/禁用直接进终态；其余进 FADING_OUT 等淡出完成。 */
  terminate(reason: TerminateReason): boolean {
    if (this.latched || isTerminal(this.state)) return false;
    this.latched = true;
    this.reason = reason;
    if (reason === "circuit-break") this.state = "FAILED";
    else if (reason === "disabled" || reason === "safe-mode-skip") this.state = "DESTROYED";
    else if (this.state === "IDLE") this.state = "DESTROYED";
    else this.state = "FADING_OUT";
    return true;
  }

  /** 幂等销毁标记：重复调用只第一次返回 true。 */
  markDestroyed(): boolean {
    if (this.destroyed) return false;
    this.destroyed = true;
    if (!isTerminal(this.state)) this.state = "DESTROYED";
    return true;
  }
  get isDestroyed() { return this.destroyed; }
  get isLatched() { return this.latched; }
}
