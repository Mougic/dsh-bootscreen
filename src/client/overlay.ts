// overlay.ts — 无边框播放层（Shadow DOM 隔离，深色磨砂玻璃、大圆角、ease-out）
// 先占位后填充：内置星幕图 + 文字立即出现，素材异步淡入；素材失败只展示文字层（降级不变）。
// 网络条目走 host 缓存路由 /bootscreen/cache?url=（安全模式已被 playableItems 整表忽略）；
// 背景音乐与门：bgm.enabled + ref + bgm.volume>0 + 非安全模式，默认全关静音；destroy 释放。
import { isAudible, type BootConfig, type PlaylistItem } from "../core/config.ts";
import { nextIndex, playableItems } from "../core/playlist.ts";
import { canopyIconSvg } from "./icon.ts";
import { normalizeLang, t } from "./i18n.ts";

export interface OverlayHandle {
  host: HTMLElement;
  fadeOut(ms: number): void;
  destroy(): void;
  setOnAssetFailed(cb: () => void): void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 纯函数：文字位置 → CSS 定位（bottom-center / top-center / center / bottom-left）。 */
export function textPositionCss(position: string): string {
  switch (position) {
    case "top-center": return "left:50%;transform:translateX(-50%);top:10%";
    case "center": return "left:50%;top:58%;transform:translate(-50%,-50%)";
    case "bottom-left": return "left:24px;bottom:10%";
    case "bottom-center":
    default: return "left:50%;transform:translateX(-50%);bottom:12%";
  }
}

/** 纯函数：条目播放地址。本地走 asset 路由，网络走缓存路由。 */
export function itemUrl(item: PlaylistItem): string {
  return item.source === "network"
    ? `/bootscreen/cache?url=${encodeURIComponent(item.ref)}`
    : `/bootscreen/asset?id=${encodeURIComponent(item.ref)}`;
}

/** 纯函数：背景音乐与门。任一关 / 音量 0 / 安全模式 → 静音。 */
export function bgmAudible(cfg: BootConfig, safeMode: boolean): boolean {
  if (safeMode || cfg.safeMode) return false;
  const bgm = cfg.audio.bgm;
  return !!bgm.enabled && !!bgm.ref && bgm.volume > 0;
}

export function createOverlay(cfg: BootConfig, safeMode: boolean, opts: { preview?: boolean } = {}): OverlayHandle {
  const host = document.createElement("div");
  host.setAttribute("data-dsh-bootscreen", opts.preview ? "preview" : "boot");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483000;margin:0;padding:0;border:0;";
  const root = host.attachShadow({ mode: "open" });
  const reducedMotion = (() => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
  })();
  const fade = reducedMotion ? Math.min(cfg.timing.fadeOutMs, 80) : cfg.timing.fadeOutMs;
  const mediaFade = reducedMotion ? 0 : 400;
  const align = cfg.text.align === "left" ? "left" : cfg.text.align === "right" ? "right" : "center";
  const fontSize = clamp(Number(cfg.text.fontSize) || 15, 10, 48);
  const opacity = clamp(Number(cfg.text.opacity ?? 0.85), 0, 1);
  const lang = normalizeLang(cfg.language);
  root.innerHTML = `
  <style>
    :host{all:initial}
    .layer{position:absolute;inset:0;background:radial-gradient(120% 120% at 50% 20%,#2c2c34 0%,#141419 55%,#0b0b0f 100%);
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;
      opacity:1;transition:opacity ${fade}ms ease-out;overflow:hidden;cursor:pointer}
    .layer.fading{opacity:0;pointer-events:none}
    .media{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity ${mediaFade}ms ease-out}
    .media.on{opacity:1}
    .glass{position:absolute;${textPositionCss(cfg.text.position)};
      background:rgba(28,28,34,.55);backdrop-filter:blur(20px) saturate(1.4);-webkit-backdrop-filter:blur(20px) saturate(1.4);
      border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:14px 22px;max-width:80vw;
      color:#f5f5f7;text-align:${align};
      font-size:${fontSize}px;opacity:${opacity};letter-spacing:.02em;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    .mark{position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);width:76px;height:76px;
      display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 12px 32px rgba(0,0,0,.4))}
    .hint{position:absolute;right:18px;bottom:16px;color:rgba(245,245,247,.45);font-size:12px}
  </style>
  <div class="layer" part="layer">
    <div class="mark" aria-hidden="true">${canopyIconSvg(76, "color")}</div>
    ${cfg.text.content ? `<div class="glass"></div>` : ""}
    <div class="hint"></div>
  </div>`;
  const layer = root.querySelector(".layer") as HTMLElement;
  const glass = root.querySelector(".glass") as HTMLElement | null;
  if (glass) glass.textContent = cfg.text.content; // textContent 防注入
  const hint = root.querySelector(".hint") as HTMLElement | null;
  if (hint) hint.textContent = t(lang, "skipHint");

  let destroyed = false;
  let mediaEl: HTMLVideoElement | HTMLImageElement | null = null;
  let bgmEl: HTMLAudioElement | null = null;
  let advanceTimer: ReturnType<typeof setTimeout> | null = null;
  let onAssetFailed: (() => void) | null = null;
  const items = playableItems(cfg.playlist, safeMode);
  let index = -1;
  let failures = 0;

  const clearMedia = () => {
    if (advanceTimer) { clearTimeout(advanceTimer); advanceTimer = null; }
    if (mediaEl) {
      try { (mediaEl as HTMLVideoElement).pause?.(); } catch { /* ignore */ }
      try { mediaEl.removeAttribute("src"); (mediaEl as HTMLVideoElement).load?.(); } catch { /* ignore */ }
      mediaEl.remove(); mediaEl = null;
    }
  };
  const clearBgm = () => {
    if (!bgmEl) return;
    try { bgmEl.pause(); } catch { /* ignore */ }
    try { bgmEl.removeAttribute("src"); bgmEl.load(); } catch { /* ignore */ }
    bgmEl.remove(); bgmEl = null;
  };
  const startBgm = () => {
    if (destroyed || !bgmAudible(cfg, safeMode)) return;
    try {
      const ref = String(cfg.audio.bgm.ref);
      const a = document.createElement("audio");
      a.src = /^https:\/\//i.test(ref)
        ? `/bootscreen/cache?url=${encodeURIComponent(ref)}`
        : `/bootscreen/asset?id=${encodeURIComponent(ref)}`;
      a.loop = true;
      a.volume = clamp(cfg.audio.bgm.volume, 0, 1);
      a.preload = "auto";
      bgmEl = a;
      layer.appendChild(a);
      const p = a.play();
      if (p && typeof p.catch === "function") p.catch(() => clearBgm()); // 自动播放被拒：静默放弃，绝不弹窗
    } catch { clearBgm(); }
  };
  const playNext = () => {
    if (destroyed || items.length === 0) return;
    index = nextIndex(index, items.length, cfg.loop);
    if (index < 0) return; // once 播完停在最后一帧/文字层
    const item: PlaylistItem = items[index];
    clearMedia();
    const url = itemUrl(item);
    try {
      if (item.kind === "video") {
        const v = document.createElement("video");
        v.className = "media"; v.src = url; v.playsInline = true; v.preload = "auto";
        const audible = isAudible(cfg, item, safeMode);
        v.muted = !audible; v.volume = audible ? cfg.audio.volume : 0;
        v.loop = cfg.loop === "single";
        v.addEventListener("canplay", () => { v.classList.add("on"); failures = 0; }, { once: true });
        v.addEventListener("error", () => fail(), { once: true });
        v.addEventListener("ended", () => { if (cfg.loop !== "single") playNext(); });
        mediaEl = v; layer.prepend(v);
        const p = v.play();
        if (p && typeof p.catch === "function") p.catch(() => {
          // 自动播放被拒：强制静音重试一次，仍失败降级文字层，绝不弹窗
          try { v.muted = true; v.volume = 0; const p2 = v.play(); p2?.catch?.(() => fail()); }
          catch { fail(); }
        });
        if (item.durationMs > 0 && cfg.loop !== "single")
          advanceTimer = setTimeout(() => playNext(), Math.max(item.durationMs, 500));
      } else {
        const img = document.createElement("img");
        img.className = "media"; img.alt = ""; img.src = url;
        img.addEventListener("load", () => { img.classList.add("on"); failures = 0; }, { once: true });
        img.addEventListener("error", () => fail(), { once: true });
        mediaEl = img; layer.prepend(img);
        advanceTimer = setTimeout(() => playNext(), Math.max(item.durationMs || 4000, 500));
      }
    } catch { fail(); }
  };
  const fail = () => {
    if (destroyed) return;
    failures += 1;
    clearMedia();
    try { onAssetFailed?.(); } catch { /* ignore */ }
    if (failures < items.length) playNext(); // 跳过坏条；全表失败只剩文字层
  };
  // 素材/BGM 异步填充，不阻塞占位展示
  setTimeout(() => { try { playNext(); startBgm(); } catch { /* ignore */ } }, 0);

  return {
    host,
    fadeOut(ms: number) {
      try {
        const d = reducedMotion ? Math.min(ms, 80) : ms;
        layer.style.transitionDuration = `${Math.max(0, d)}ms`;
        layer.classList.add("fading");
      } catch { /* ignore */ }
    },
    destroy() {
      if (destroyed) return; destroyed = true;
      clearMedia();
      clearBgm();
      try { host.remove(); } catch { /* ignore */ }
    },
    setOnAssetFailed(cb) { onAssetFailed = cb; },
  };
}
