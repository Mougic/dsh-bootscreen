// client/index.ts — 浏览器半体入口。apply 同步返回；展示判定/就绪/熔断全异步隔离，
// 任何异常都放行 DSH。覆盖窗口：client 已执行 → 界面就绪（宿主首屏前空白覆盖不了）。
// P0-2：入口 + 快捷键在展示判定前安装，配置损坏/禁用也能进设置自救。
// P0-5：日志节流（同事件 10s 合并）、探活失败只记首次 + 状态变化。
// P0-6：visibilitychange 终止记 hidden-skip，不计熔断。
import { degradeConfigForSnapshot, defaultConfig, validateConfig, type BootConfig } from "../core/config.ts";
import { BootStateMachine, type TerminateReason } from "../core/state-machine.ts";
import { ReadinessMerger, readyDelayMs } from "../core/readiness.ts";
import { shouldAutoSafe } from "../core/log.ts";
import { createOverlay, type OverlayHandle } from "./overlay.ts";
import { DEFAULT_SELECTORS, domHasContent, domReadyNow, subscribeDomReady } from "./readiness-dom.ts";
import { openSettings, type SettingsApi } from "./settings.ts";
import { installHostSettingsEntry, type HostSettingsHandle, type HostSettingsStatus } from "./host-settings.ts";
import { canopyFaviconDataUri, canopyIconSvg } from "./icon.ts";
import { normalizeLang, t } from "./i18n.ts";

export const name = "dsh-bootscreen";
const SNAPSHOT_KEY = "dsh-bootscreen:snapshot";
const OUTCOMES_KEY = "dsh-bootscreen:outcomes";
const ENTRY_POS_KEY = "dsh-bootscreen:entry-pos";

export interface Snapshot { config: BootConfig; safetyMode: string; invalid: boolean }

/* A1 快照先展示决策（纯函数）：有可用快照立即展示不等 host；损坏/禁用/无快照不抢跑。
   防禁用闪烁：每次保存/host 拉取都写快照，正常禁用已在快照里、不会展示；
   仅「外部改 env/配置后首次启动」可能闪 <250ms，host 决定回来立即撤层（取舍见 README）。 */
export interface ShowDecision { show: boolean; safeMode: boolean; reason: string }
export function snapshotShowDecision(
  snap: Snapshot | null, corrupt: boolean, autoSafe: boolean,
): ShowDecision {
  if (corrupt) return { show: false, safeMode: false, reason: "snapshot-corrupt" };
  if (!snap) return { show: false, safeMode: false, reason: "no-snapshot" };
  if (snap.invalid) return { show: false, safeMode: false, reason: "config-invalid" };
  if (snap.safetyMode === "disabled" || !snap.config.enabled)
    return { show: false, safeMode: false, reason: "disabled" };
  return {
    show: true,
    safeMode: snap.safetyMode === "safe" || snap.config.safeMode || autoSafe,
    reason: "snapshot",
  };
}

export type HostCorrection =
  | "keep" | "terminate-disabled" | "terminate-safe-escalation" | "show-now" | "stay-hidden";
/** host 权威配置回来后如何修正已按快照展示的层（纯函数）。安全决定只收紧不放松本次展示。 */
export function hostCorrection(
  shown: { safeMode: boolean } | null, host: Snapshot,
): HostCorrection {
  const hostDisabled = host.invalid || host.safetyMode === "disabled" || !host.config.enabled;
  if (hostDisabled) return shown ? "terminate-disabled" : "stay-hidden";
  const hostSafe = host.safetyMode === "safe" || host.config.safeMode;
  // 已按非安全模式展示（网络/音频可能已启动）而 host 要求安全：立即撤层，不带病继续
  if (shown && hostSafe && !shown.safeMode) return "terminate-safe-escalation";
  if (!shown) return "show-now";
  return "keep"; // 配置细节差异本次不换层，下次启动用 host 新配置
}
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
  try {
    // 快照体积上限：超限降级只保留第一画面首帧，仍超限放弃快照（下次走 host 配置）
    const degraded = degradeConfigForSnapshot(s.config);
    if (!degraded) { localStorage.removeItem(SNAPSHOT_KEY); return; }
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...s, config: degraded }));
  } catch { /* ignore */ }
}

/** 首帧素材预载（本地优先）：第一画面本地图片/动图提前解码，网络素材不抢跑。 */
export function preloadFirstSceneAssets(cfg: BootConfig): number {
  let n = 0;
  try {
    for (const e of cfg.scenes?.[0]?.elements ?? []) {
      if (e.source !== "local" || !e.ref || (e.kind !== "image" && e.kind !== "animated")) continue;
      const img = new Image();
      img.src = `/bootscreen/asset?id=${encodeURIComponent(e.ref)}`;
      n += 1;
    }
  } catch { /* 预载失败不影响展示 */ }
  return n;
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

/* 日志节流：同事件（event+code+reason）10s 内合并，合并数随下条带出 */
const logThrottle = new Map<string, { last: number; suppressed: number }>();
export function shouldLog(key: string, now: number, windowMs = 10_000): { send: boolean; suppressed: number } {
  const prev = logThrottle.get(key);
  if (prev && now - prev.last < windowMs) {
    prev.suppressed += 1;
    return { send: false, suppressed: prev.suppressed };
  }
  const suppressed = prev?.suppressed ?? 0;
  logThrottle.set(key, { last: now, suppressed: 0 });
  return { send: true, suppressed };
}
function logEvent(event: string, detail?: Record<string, unknown>) {
  try {
    const key = `${event}|${String(detail?.code ?? "")}|${String(detail?.reason ?? "")}`;
    const gate = shouldLog(key, Date.now());
    if (!gate.send) return;
    const body = gate.suppressed > 0 ? { ...detail, count: gate.suppressed } : detail;
    fetch("/bootscreen/log", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, detail: body }), keepalive: true }).catch(() => {});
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
  const applyStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (typeof document === "undefined" || !document.body) return null;
  const disposers: Array<() => void> = [];

  /* 同步读快照定初始状态；损坏也用默认配置装入口（自救通道） */
  const initialSnapshot = readSnapshot();
  const initialSnap: Snapshot | null =
    initialSnapshot && initialSnapshot !== "corrupt" ? initialSnapshot : null;
  let currentConfig: BootConfig = initialSnap ? initialSnap.config : defaultConfig();
  let configInvalid = initialSnapshot === "corrupt" || !!initialSnap?.invalid;
  let safetyMode = initialSnap ? initialSnap.safetyMode : "enabled";
  let settingsClose: (() => void) | null = null;
  let entryStatus: HostSettingsStatus = "not-found";
  let hostSettings: HostSettingsHandle | null = null;
  let entryBtn: HTMLButtonElement | null = null;
  let previewStop: (() => void) | null = null;
  let firstFrameMs: number | null = null; // client 执行→天幕可见量测（诊断页展示）

  // 悬浮入口默认不显示：官方子按钮 + Alt+Shift+B 为主入口；always=设置开启，auto=注入失败才回退
  const entryMode = (): "auto" | "always" | "never" => currentConfig.entryMode ?? "never";
  let overlayActive = 0; // 启动/预览层展示期间隐藏悬浮入口图标（启动页不出现本程序图标）
  const updateEntryVisibility = () => {
    if (!entryBtn) return;
    const mode = entryMode();
    const show = overlayActive === 0 && (mode === "always" || (mode === "auto" && entryStatus !== "injected"));
    entryBtn.style.display = show ? "flex" : "none";
  };

  /* favicon 同步：默认关；开启换天幕图标（标题不变），关闭/卸载恢复原 favicon */
  let faviconOriginal: { href: string | null; rel: string | null } | null = null;
  let faviconLink: HTMLLinkElement | null = null;
  const applyFavicon = () => {
    try {
      if (currentConfig.faviconSync) {
        if (!faviconLink) {
          const existing = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
          faviconOriginal = existing
            ? { href: existing.getAttribute("href"), rel: existing.getAttribute("rel") }
            : { href: null, rel: null };
          faviconLink = existing ?? document.createElement("link");
          if (!existing) document.head.appendChild(faviconLink);
        }
        faviconLink.setAttribute("rel", "icon");
        faviconLink.setAttribute("type", "image/svg+xml");
        faviconLink.setAttribute("href", canopyFaviconDataUri());
      } else if (faviconLink) {
        if (faviconOriginal?.href) {
          faviconLink.setAttribute("href", faviconOriginal.href);
          if (faviconOriginal.rel) faviconLink.setAttribute("rel", faviconOriginal.rel);
          faviconLink.removeAttribute("type");
        } else {
          faviconLink.remove();
        }
        faviconLink = null;
        faviconOriginal = null;
      }
    } catch { /* favicon 失败不影响任何功能 */ }
  };

  const openSettingsUi = () => {
    try {
      settingsClose?.();
      settingsClose = openSettings(currentConfig, api, { invalid: configInvalid });
    } catch { /* ignore */ }
  };

  let installedEntryLang = "";
  const installHostEntry = () => {
    try {
      const langNow = normalizeLang(currentConfig.language);
      if (hostSettings && installedEntryLang === langNow) { updateEntryVisibility(); return; }
      installedEntryLang = langNow;
      hostSettings?.dispose();
      hostSettings = installHostSettingsEntry({
        label: t(normalizeLang(currentConfig.language), "entryLabel"),
        onOpen: openSettingsUi,
        onStatus: (s) => {
          entryStatus = s;
          logEvent(s === "injected" ? "settings-entry-injected" : "settings-entry-not-found", { code: s });
          updateEntryVisibility();
        },
      });
      entryStatus = hostSettings.status();
      updateEntryVisibility();
    } catch { entryStatus = "not-found"; updateEntryVisibility(); }
  };

  /* 悬浮入口：天幕 SVG 图标、可拖动记忆位置；entryMode 决定显隐 */
  const installFloatingEntry = () => {
    try {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.innerHTML = canopyIconSvg(20, "mono");
      btn.title = `${t(normalizeLang(currentConfig.language), "appName")} (Alt+Shift+B)`;
      btn.setAttribute("aria-label", btn.title);
      btn.setAttribute("data-dsh-bootscreen", "entry");
      btn.style.cssText =
        "position:fixed;right:14px;bottom:14px;z-index:2147482999;width:36px;height:36px;border-radius:12px;" +
        "border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.14);color:inherit;cursor:pointer;" +
        "backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);opacity:.75;display:flex;" +
        "align-items:center;justify-content:center;padding:0;touch-action:none";
      try {
        const pos = JSON.parse(localStorage.getItem(ENTRY_POS_KEY) || "null");
        if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
          btn.style.left = `${Math.min(Math.max(0, pos.x), window.innerWidth - 40)}px`;
          btn.style.top = `${Math.min(Math.max(0, pos.y), window.innerHeight - 40)}px`;
          btn.style.right = "auto";
          btn.style.bottom = "auto";
        }
      } catch { /* 位置损坏用默认右下 */ }
      let drag: { startX: number; startY: number; origX: number; origY: number; moved: boolean } | null = null;
      btn.addEventListener("pointerdown", (e) => {
        const r = btn.getBoundingClientRect();
        drag = { startX: e.clientX, startY: e.clientY, origX: r.left, origY: r.top, moved: false };
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      });
      btn.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        btn.style.left = `${Math.min(Math.max(0, drag.origX + dx), window.innerWidth - 40)}px`;
        btn.style.top = `${Math.min(Math.max(0, drag.origY + dy), window.innerHeight - 40)}px`;
        btn.style.right = "auto";
        btn.style.bottom = "auto";
      });
      let suppressClick = false;
      btn.addEventListener("pointerup", () => {
        if (drag?.moved) {
          suppressClick = true; // 拖动结束抑制随后的 click，避免误开设置
          const r = btn.getBoundingClientRect();
          try { localStorage.setItem(ENTRY_POS_KEY, JSON.stringify({ x: r.left, y: r.top })); } catch { /* ignore */ }
        }
        drag = null;
      });
      btn.addEventListener("click", (e) => {
        if (suppressClick) { suppressClick = false; e.preventDefault(); return; }
        openSettingsUi();
      });
      document.body.appendChild(btn);
      entryBtn = btn;
      disposers.push(() => { try { btn.remove(); } catch { /* ignore */ } });
      updateEntryVisibility();
    } catch { /* 入口失败不影响启动层 */ }
  };

  const afterConfigChange = (prevLang: string) => {
    configInvalid = false;
    writeSnapshot({ config: currentConfig, safetyMode, invalid: false });
    updateEntryVisibility();
    applyFavicon();
    if (normalizeLang(currentConfig.language) !== prevLang) installHostEntry(); // 子按钮文案跟随语言
  };

  const api: SettingsApi = {
    async save(cfg) {
      try {
        const prevLang = normalizeLang(currentConfig.language);
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ config: cfg }) });
        if (!res.ok) return false;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        safetyMode = String(data.safety?.mode || "enabled");
        afterConfigChange(prevLang);
        return true;
      } catch { return false; }
    },
    async reset() {
      try {
        const prevLang = normalizeLang(currentConfig.language);
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reset" }) });
        if (!res.ok) return null;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        safetyMode = String(data.safety?.mode || "enabled");
        afterConfigChange(prevLang);
        return currentConfig;
      } catch { return null; }
    },
    async importJson(json) {
      try {
        const prevLang = normalizeLang(currentConfig.language);
        const res = await fetch("/bootscreen/config", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "import", json }) });
        if (!res.ok) return null;
        const data = await res.json();
        currentConfig = validateConfig(data.config).config;
        safetyMode = String(data.safety?.mode || safetyMode);
        afterConfigChange(prevLang);
        return currentConfig;
      } catch { return null; }
    },
    async upload(file) {
      try {
        const res = await fetch("/bootscreen/asset", { method: "POST", body: file }); // File 直传，浏览器流式发送
        if (!res.ok) return null;
        const data = await res.json();
        const kind = data.asset.kind as "video" | "image" | "audio";
        return { id: data.asset.id, kind, animated: !!data.asset.animated };
      } catch { return null; }
    },
    preview(cfg) {
      return new Promise<void>((resolve) => {
        previewStop?.();
        previewStop = runOverlay(cfg, cfg.safeMode, true, () => { previewStop = null; resolve(); });
      });
    },
    async deleteAsset(id) {
      try {
        const res = await fetch(`/bootscreen/asset?id=${encodeURIComponent(id)}`, { method: "DELETE" });
        return res.ok;
      } catch { return false; }
    },
    async diagnostics() {
      let hostDiag: Record<string, unknown> | null = null;
      try {
        const res = await fetch("/bootscreen/diagnostics", { cache: "no-store" });
        if (res.ok) hostDiag = await res.json();
      } catch { /* host 诊断不可用时只给 client 侧 */ }
      const outcomes = recentOutcomes();
      return {
        ...(hostDiag ?? {}),
        lastOutcome: (hostDiag as any)?.lastOutcome ?? outcomes[outcomes.length - 1] ?? null,
        safetyMode,
        configInvalid,
        entryStatus,
        firstFrameMs,
        immediately: true, // v0.4 真机试验：package.json dsh.client.immediately=true，异常改回 false 回退
        sceneCount: currentConfig.scenes?.length ?? 1,
      };
    },
    async clearCache() {
      try {
        const res = await fetch("/bootscreen/cache", { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "clear" }) });
        if (!res.ok) return null;
        return await res.json().catch(() => ({ ok: true }));
      } catch { return null; }
    },
    async cleanupOrphans(keepIds) {
      try {
        const res = await fetch("/bootscreen/asset", { method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cleanup", keepIds }) });
        if (!res.ok) return null;
        return await res.json().catch(() => ({ ok: true }));
      } catch { return null; }
    },
    async listAssets() {
      try {
        const res = await fetch("/bootscreen/asset", { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "list" }) });
        if (!res.ok) return null;
        return await res.json().catch(() => null);
      } catch { return null; }
    },
    entryStatus: () => entryStatus,
    entryProbe: () => hostSettings?.probe() ?? { status: entryStatus, candidates: [] },
  };

  /* P0-2：入口 + 快捷键 + 官方子按钮注入 + favicon，全部在展示判定之前安装 */
  installFloatingEntry();
  installHostEntry();
  applyFavicon();
  const onShortcut = (e: KeyboardEvent) => {
    if (e.altKey && e.shiftKey && (e.key === "B" || e.key === "b")) { e.preventDefault(); openSettingsUi(); }
  };
  try { window.addEventListener("keydown", onShortcut); disposers.push(() => window.removeEventListener("keydown", onShortcut)); }
  catch { /* ignore */ }
  disposers.push(() => { try { hostSettings?.dispose(); } catch { /* ignore */ } });
  disposers.push(() => { try { settingsClose?.(); } catch { /* ignore */ } });
  disposers.push(() => {
    // 卸载恢复原 favicon
    const keep = currentConfig.faviconSync;
    currentConfig = { ...currentConfig, faviconSync: false };
    applyFavicon();
    currentConfig = { ...currentConfig, faviconSync: keep };
  });

  function runOverlay(
    cfg: BootConfig, safeMode: boolean, preview = false, onDone?: () => void,
  ): (reason?: TerminateReason) => void {
    const sm = new BootStateMachine();
    const startedAt = performance.now();
    const shownMs = () => performance.now() - startedAt;
    let overlay: OverlayHandle | null = null;
    let outcomeOverride: string | null = null;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const cleanups: Array<() => void> = [];
    const later = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); timers.push(t); return t; };

    let overlayCounted = false;
    const destroyAll = () => {
      if (!sm.markDestroyed()) return;
      if (overlayCounted) { overlayCounted = false; overlayActive = Math.max(0, overlayActive - 1); updateEntryVisibility(); }
      timers.forEach(clearTimeout);
      cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
      try { overlay?.destroy(); } catch { /* ignore */ }
      if (!preview) {
        const outcome = outcomeOverride ?? sm.reason;
        if (outcome) recordOutcome(outcome);
      }
      try { onDone?.(); } catch { /* ignore */ }
    };
    const terminate = (reason: TerminateReason) => {
      if (!sm.terminate(reason)) return;
      logEvent("terminate", { reason: outcomeOverride ?? reason, shownMs: Math.round(shownMs()) });
      if (reason === "circuit-break" || reason === "disabled" || outcomeOverride === "hidden-skip") {
        destroyAll();
        return;
      }
      // 就绪/硬上限终止走当前画面退出动画，钳制 ≤400ms，硬上限不被动画拖延
      const exitMs = overlay?.exitDurationMs() ?? cfg.timing.fadeOutMs;
      try { overlay?.fadeOut(exitMs); } catch { /* ignore */ }
      // 淡出双保险：动画时长 + 200ms 兜底强制销毁
      later(() => { sm.dispatch("fade-timeout"); destroyAll(); }, exitMs + 200);
    };
    const ready = () => {
      const delay = preview ? 0 : readyDelayMs(shownMs(), cfg.timing.minShowMs);
      if (delay > 0) later(() => terminate("ready"), delay);
      else terminate("ready");
    };

    try {
      sm.dispatch("start");
      if (!preview) preloadFirstSceneAssets(cfg);
      overlay = createOverlay(cfg, safeMode, { preview });
      document.body.appendChild(overlay.host);
      if (!preview && firstFrameMs === null) {
        firstFrameMs = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - applyStartedAt);
      }
      overlayCounted = true; overlayActive += 1; updateEntryVisibility();
      overlay.setOnAssetFailed(() => logEvent("asset-failed", { code: "degraded" }));
      logEvent(preview ? "preview-show" : "show", { mode: safeMode ? "safe" : "enabled" });
      later(() => sm.dispatch("placeholder-timeout"), 800);
      if (!preview) {
        later(() => terminate("fallback-timeout"), cfg.timing.fallbackMs);
        later(() => terminate("hard-limit"), cfg.timing.hardLimitMs);
      } else {
        later(() => terminate("preview-stop"), Math.min(cfg.timing.hardLimitMs, 15000));
      }

      // 点击一律跳过（长按开设置已删除，入口收敛为官方子按钮/悬浮按钮/快捷键）
      const onPointer = () => terminate(preview ? "preview-stop" : "user-skip");
      overlay.host.addEventListener("pointerdown", onPointer);
      cleanups.push(() => overlay?.host.removeEventListener("pointerdown", onPointer));
      const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") terminate(preview ? "preview-stop" : "user-skip"); };
      try { window.addEventListener("keydown", onKey, true); cleanups.push(() => window.removeEventListener("keydown", onKey, true)); }
      catch { /* Esc 监听失败不影响自动退出 */ }
      // P0-6：切后台/最小化终止记 hidden-skip，不计熔断（shouldAutoSafe 只计 circuit-break）
      const onVis = () => {
        if (!document.hidden) return;
        outcomeOverride = "hidden-skip";
        // core 状态机若已支持 hidden-skip reason 直接用，否则借 user-skip 通道、outcome 记 hidden-skip
        terminate("hidden-skip" as TerminateReason);
      };
      try { document.addEventListener("visibilitychange", onVis); cleanups.push(() => document.removeEventListener("visibilitychange", onVis)); }
      catch { /* ignore */ }

      if (!preview) {
        const merger = new ReadinessMerger({ mediumConfirmCount: 2, minShowMs: cfg.timing.minShowMs });
        const selectors = cfg.readiness.domSelectors.length ? cfg.readiness.domSelectors : DEFAULT_SELECTORS;
        cleanups.push(subscribeDomReady(selectors, () => {
          if (merger.observe("dom-ready", true, { shownMs: shownMs(), domHasContent: true })) ready();
        }));
        // 路由探活（中信号）：间隔退避；失败只记首次 + 状态变化（P0-5）
        let probeDelay = cfg.readiness.probeIntervalMs;
        let probeOk: boolean | null = null;
        const probe = async () => {
          if (sm.isLatched || sm.isDestroyed) return;
          let ok = false;
          try {
            const ctl = new AbortController();
            const t = setTimeout(() => ctl.abort(), 800);
            const res = await fetch("/bootscreen/probe", { signal: ctl.signal, cache: "no-store" });
            clearTimeout(t); ok = res.ok;
          } catch { ok = false; }
          if (!ok && probeOk !== false) logEvent("probe-failed", { code: "degraded" });
          if (ok && probeOk === false) logEvent("probe-recovered", { code: "ok" });
          probeOk = ok;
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
    return (reason?: TerminateReason) => terminate(reason ?? (preview ? "preview-stop" : "user-skip"));
  }

  // 展示判定（异步，不阻塞宿主）；入口已在判定前安装，损坏/禁用只跳过展示、不关自救通道
  // A1：有可用快照立即展示（不等 host，省 250–400ms 覆盖窗口），host 配置回来只修正安全决定。
  void (async () => {
    try {
      if (initialSnapshot === "corrupt") logEvent("config-invalid", { code: "snapshot-corrupt" });
      const autoSafe = shouldAutoSafe(recentOutcomes());
      if (autoSafe) logEvent("auto-safe-mode", { code: "circuit-history" });
      const selectorsOf = (cfg: BootConfig) =>
        cfg.readiness.domSelectors.length ? cfg.readiness.domSelectors : DEFAULT_SELECTORS;
      const alreadyReady = (cfg: BootConfig) => domReadyNow(selectorsOf(cfg)) && domHasContent();

      let shown: { safeMode: boolean; terminate: (r: TerminateReason) => void } | null = null;
      const decision = snapshotShowDecision(initialSnap, initialSnapshot === "corrupt", autoSafe);
      if (decision.show) {
        if (alreadyReady(currentConfig)) logEvent("already-ready", { code: "skip" });
        else shown = { safeMode: decision.safeMode, terminate: runOverlay(currentConfig, decision.safeMode) };
      }

      // host 权威配置与 env 安全决定（短超时）；问不到则维持快照决定（兜底/硬上限保护）
      const hostSnap = await fetchHostConfig(initialSnapshot ? 250 : 400);
      if (!hostSnap) {
        if (!shown && !initialSnap && initialSnapshot !== "corrupt") {
          // 无快照且 host 问不到（首次安装路由未就绪）：旧行为用默认配置展示
          if (alreadyReady(currentConfig)) logEvent("already-ready", { code: "skip" });
          else runOverlay(currentConfig, autoSafe || currentConfig.safeMode);
        }
        return;
      }
      writeSnapshot(hostSnap);
      currentConfig = hostSnap.config;
      safetyMode = hostSnap.safetyMode;
      configInvalid = hostSnap.invalid;
      updateEntryVisibility();
      applyFavicon();
      installHostEntry(); // 语言/配置以 host 为准重装子按钮文案

      const action = hostCorrection(shown, hostSnap);
      if (action === "terminate-disabled") {
        logEvent("disabled", { source: "host-correction" });
        shown?.terminate("disabled"); // 立即撤层，不淡出
      } else if (action === "terminate-safe-escalation") {
        logEvent("auto-safe-mode", { code: "host-correction" });
        shown?.terminate("disabled");
      } else if (action === "show-now") {
        const cfg = currentConfig;
        const safeMode = safetyMode === "safe" || cfg.safeMode || autoSafe;
        if (alreadyReady(cfg)) logEvent("already-ready", { code: "skip" });
        else runOverlay(cfg, safeMode);
      } else if (action === "stay-hidden") {
        logEvent(configInvalid ? "config-invalid" : "disabled",
          { code: configInvalid ? "skip-show" : safetyMode === "disabled" ? "env" : "config" });
      }
      // keep：本次继续按快照展示，配置细节差异下次启动生效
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
