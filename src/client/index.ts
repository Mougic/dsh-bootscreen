// client/index.ts — 浏览器半体入口。apply 同步返回；展示判定/就绪/熔断全异步隔离，
// 任何异常都放行 DSH。覆盖窗口：client 已执行 → 界面就绪（宿主首屏前空白覆盖不了）。
import { defaultConfig, validateConfig, type BootConfig } from "../core/config.ts";
import { BootStateMachine, type TerminateReason } from "../core/state-machine.ts";
import { ReadinessMerger, readyDelayMs } from "../core/readiness.ts";
import { shouldAutoSafe } from "../core/log.ts";
import { createOverlay, type OverlayHandle } from "./overlay.ts";
import { DEFAULT_SELECTORS, domHasContent, domReadyNow, subscribeDomReady } from "./readiness-dom.ts";
import { openSettings } from "./settings.ts";

export const name = "dsh-bootscreen";
const SNAPSHOT_KEY = "dsh-bootscreen:snapshot";
const OUTCOMES_KEY = "dsh-bootscreen:outcomes";

interface Snapshot { config: BootConfig; safetyMode: string; invalid: boolean }
function readSnapshot(): Snapshot | "corrupt" | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const v = validateConfig(parsed?.config);
    if (!v.ok) return "corrupt";
    return { config: v.config, safetyMode: String(parsed.safetyMode || "enabled"), invalid: !!parsed.invalid };
  } catch { return "corrupt"; }
}
function writeSnapshot(s: Snapshot) {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
function recordOutcome(reason: string) {
  try {
    const arr = JSON.parse(localStorage.getItem(OUTCOMES_KEY) || "[]");
    arr.push(reason);
    localStorage.setItem(OUTCOMES_KEY, JSON.stringify(arr.slice(-10)));
  } catch { /* ignore */ }
}
function recentOutcomes(): string[] {
  try { return JSON.parse(localStorage.getItem(OUTCOMES_KEY) || "[]"); } catch { return []; }
}
function logEvent(event: string, detail?: Record<string, unknown>) {
  try {
    fetch("/bootscreen/log", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, detail }), keepalive: true }).catch(() => {});
  } catch { /* 日志失败丢弃 */ }
}
async function fetchHostConfig(timeoutMs: number): Promise<Snapshot | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const res = await fetch("/bootscreen/config", { signal: ctl.signal, cache: "no-store" });
    clearTimeout(t);
    if (!res.ok) return null;
    const data = await res.json();
    const v = validateConfig(data?.config);
    return { config: v.config, safetyMode: String(data?.safety?.mode || "enabled"), invalid: !!data?.invalid || !v.ok };
  } catch { return null; }
}

export function apply(ctx: any) {
  if (typeof document === "undefined" || !document.body) return null;
  const disposers: Array<() => void> = [];
  let currentConfig: BootConfig = defaultConfig();
  let settingsClose: (() => void) | null = null;

  const api = {
    async save(cfg: BootConfig) {
      try {
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: cfg }) });
        if (!res.ok) return false;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        writeSnapshot({ config: currentConfig, safetyMode: String(data.safety?.mode || "enabled"), invalid: false });
        return true;
      } catch { return false; }
    },
    async reset() {
      try {
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reset" }) });
        if (!res.ok) return null;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        writeSnapshot({ config: currentConfig, safetyMode: "enabled", invalid: false });
        return currentConfig;
      } catch { return null; }
    },
    async importJson(json: string) {
      try {
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "import", json }) });
        if (!res.ok) return null;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        return currentConfig;
      } catch { return null; }
    },
    async upload(file: File) {
      try {
        const res = await fetch("/bootscreen/asset", { method: "POST", body: await file.arrayBuffer() });
        if (!res.ok) return null;
        const data = await res.json();
        return { id: data.asset.id, kind: data.asset.kind };
      } catch { return null; }
    },
    preview(cfg: BootConfig) { runOverlay(cfg, cfg.safeMode, true); },
  };
  const openSettingsUi = () => {
    try { settingsClose?.(); settingsClose = openSettings(currentConfig, api); } catch { /* ignore */ }
  };

  // 设置入口：小按钮（可关）+ Alt+Shift+B + overlay 右下角长按
  const installEntry = () => {
    if (!currentConfig.showSettingsEntry) return;
    try {
      const btn = document.createElement("button");
      btn.textContent = "天";
      btn.title = "DSH 天幕设置（Alt+Shift+B）";
      btn.setAttribute("data-dsh-bootscreen", "entry");
      btn.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:2147482999;width:30px;height:30px;border-radius:10px;" +
        "border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.14);color:inherit;font-size:13px;cursor:pointer;" +
        "backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);opacity:.55";
      btn.addEventListener("click", openSettingsUi);
      document.body.appendChild(btn);
      disposers.push(() => { try { btn.remove(); } catch { /* ignore */ } });
    } catch { /* 入口失败不影响启动层 */ }
  };
  const onShortcut = (e: KeyboardEvent) => {
    if (e.altKey && e.shiftKey && (e.key === "B" || e.key === "b")) { e.preventDefault(); openSettingsUi(); }
  };
  try { window.addEventListener("keydown", onShortcut); disposers.push(() => window.removeEventListener("keydown", onShortcut)); }
  catch { /* ignore */ }

  function runOverlay(cfg: BootConfig, safeMode: boolean, preview = false) {
    const sm = new BootStateMachine();
    const startedAt = performance.now();
    const shownMs = () => performance.now() - startedAt;
    let overlay: OverlayHandle | null = null;
    const timers: any[] = [];
    const cleanups: Array<() => void> = [];
    const later = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); timers.push(t); return t; };

    const destroyAll = () => {
      if (!sm.markDestroyed()) return;
      timers.forEach(clearTimeout);
      cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
      try { overlay?.destroy(); } catch { /* ignore */ }
      if (!preview && sm.reason) recordOutcome(sm.reason);
    };
    const terminate = (reason: TerminateReason) => {
      if (!sm.terminate(reason)) return;
      logEvent("terminate", { reason, shownMs: Math.round(shownMs()) });
      if (reason === "circuit-break" || reason === "disabled") { destroyAll(); return; }
      try { overlay?.fadeOut(cfg.timing.fadeOutMs); } catch { /* ignore */ }
      // 淡出双保险：动画时长 + 200ms 兜底强制销毁
      later(() => { sm.dispatch("fade-timeout"); destroyAll(); }, cfg.timing.fadeOutMs + 200);
    };
    const ready = () => {
      const delay = preview ? 0 : readyDelayMs(shownMs(), cfg.timing.minShowMs);
      if (delay > 0) later(() => terminate("ready"), delay);
      else terminate("ready");
    };

    try {
      sm.dispatch("start");
      overlay = createOverlay(cfg, safeMode, { preview });
      document.body.appendChild(overlay.host);
      overlay.setOnAssetFailed(() => logEvent("asset-failed", { code: "degraded" }));
      logEvent(preview ? "preview-show" : "show", { mode: safeMode ? "safe" : "enabled" });
      later(() => sm.dispatch("placeholder-timeout"), 800);
      if (!preview) {
        later(() => terminate("fallback-timeout"), cfg.timing.fallbackMs);
        later(() => terminate("hard-limit"), cfg.timing.hardLimitMs);
      } else {
        later(() => terminate("preview-stop"), Math.min(cfg.timing.hardLimitMs, 15000));
      }

      // 点击跳过（右下角长按开设置，不跳过）
      let pressTimer: any = null;
      const onPointer = (e: PointerEvent) => {
        const corner = e.clientX > window.innerWidth - 64 && e.clientY > window.innerHeight - 64;
        if (corner && !preview) {
          pressTimer = setTimeout(() => { terminate("user-skip"); openSettingsUi(); }, 600);
          const cancel = () => { if (pressTimer) clearTimeout(pressTimer); };
          window.addEventListener("pointerup", cancel, { once: true });
          return;
        }
        terminate(preview ? "preview-stop" : "user-skip");
      };
      overlay.host.addEventListener("pointerdown", onPointer);
      cleanups.push(() => overlay?.host.removeEventListener("pointerdown", onPointer));
      const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") terminate(preview ? "preview-stop" : "user-skip"); };
      try { window.addEventListener("keydown", onKey, true); cleanups.push(() => window.removeEventListener("keydown", onKey, true)); }
      catch { /* Esc 监听失败不影响自动退出 */ }
      const onVis = () => { if (document.hidden) { terminate("circuit-break"); } };
      try { document.addEventListener("visibilitychange", onVis); cleanups.push(() => document.removeEventListener("visibilitychange", onVis)); }
      catch { /* ignore */ }

      if (!preview) {
        const merger = new ReadinessMerger({ mediumConfirmCount: 2, minShowMs: cfg.timing.minShowMs });
        const selectors = cfg.readiness.domSelectors.length ? cfg.readiness.domSelectors : DEFAULT_SELECTORS;
        cleanups.push(subscribeDomReady(selectors, () => {
          if (merger.observe("dom-ready", true, { shownMs: shownMs(), domHasContent: true })) ready();
        }));
        // 路由探活（中信号）：间隔退避，失败只降级该信号源
        let probeDelay = cfg.readiness.probeIntervalMs;
        const probe = async () => {
          if (sm.isLatched || sm.isDestroyed) return;
          let ok = false;
          try {
            const ctl = new AbortController();
            const t = setTimeout(() => ctl.abort(), 800);
            const res = await fetch("/bootscreen/probe", { signal: ctl.signal, cache: "no-store" });
            clearTimeout(t); ok = res.ok;
          } catch { ok = false; logEvent("probe-timeout", { code: "degraded" }); }
          if (merger.observe("route-probe", ok, { shownMs: shownMs(), domHasContent: domHasContent() })) { ready(); return; }
          probeDelay = Math.min(probeDelay * 1.5, 1000);
          later(probe, probeDelay);
        };
        later(probe, probeDelay);
      }
      disposers.push(() => terminate("host-dispose"));
    } catch {
      // 渲染/注入异常整层熔断：移除残留、只记日志、不弹框
      logEvent("render-failed", { code: "circuit-break" });
      try { overlay?.destroy(); } catch { /* ignore */ }
      sm.terminate("circuit-break");
      destroyAll();
    }
  }

  // 展示判定（异步，不阻塞宿主）
  void (async () => {
    try {
      const snapshot = readSnapshot();
      if (snapshot === "corrupt") { logEvent("config-invalid", { code: "snapshot-corrupt-skip" }); return; }
      // 先问 host（短超时）拿权威配置与 env 安全决定；问不到用快照/默认
      const hostSnap = await fetchHostConfig(snapshot ? 250 : 400);
      const snap = hostSnap ?? snapshot;
      if (hostSnap) writeSnapshot(hostSnap);
      if (snap?.invalid) { logEvent("config-invalid", { code: "skip" }); return; } // Q6 配置损坏直接跳过
      const cfg = snap?.config ?? defaultConfig();
      currentConfig = cfg;
      const autoSafe = shouldAutoSafe(recentOutcomes());
      const safeMode = snap?.safetyMode === "safe" || cfg.safeMode || autoSafe;
      if (autoSafe) logEvent("auto-safe-mode", { code: "circuit-history" });
      installEntry();
      if (snap?.safetyMode === "disabled" || !cfg.enabled) { logEvent("disabled", { source: snap?.safetyMode === "disabled" ? "env" : "config" }); return; }
      // 界面已经就绪就不展示，避免闪一下
      const selectors = cfg.readiness.domSelectors.length ? cfg.readiness.domSelectors : DEFAULT_SELECTORS;
      if (domReadyNow(selectors) && domHasContent()) { logEvent("already-ready", { code: "skip" }); return; }
      runOverlay(cfg, safeMode);
    } catch {
      logEvent("uncaught", { code: "circuit-break" }); // 熔断跳过，DSH 照常
    }
  })();

  try {
    if (ctx && typeof ctx.effect === "function") {
      ctx.effect(() => () => disposers.forEach((fn) => { try { fn(); } catch { /* ignore */ } }), "bootscreen: ui");
    }
  } catch { /* ignore */ }
  return { openSettings: openSettingsUi };
}
