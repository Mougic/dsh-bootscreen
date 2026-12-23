// overlay.ts — 无边框播放层（Shadow DOM 隔离，深色磨砂玻璃、大圆角、ease-out）
// 先占位后填充：内置静态渐变图+文字立即出现，本地素材异步淡入；素材失败只展示文字层。
import { isAudible, type BootConfig, type PlaylistItem } from "../core/config.ts";
import { nextIndex, playableItems } from "../core/playlist.ts";

export interface OverlayHandle {
  host: HTMLElement;
  fadeOut(ms: number): void;
  destroy(): void;
  setOnAssetFailed(cb: () => void): void;
}

export function createOverlay(cfg: BootConfig, safeMode: boolean, opts: { preview?: boolean } = {}): OverlayHandle {
  const host = document.createElement("div");
  host.setAttribute("data-dsh-bootscreen", opts.preview ? "preview" : "boot");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483000;margin:0;padding:0;border:0;";
  const root = host.attachShadow({ mode: "open" });
  const fade = cfg.timing.fadeOutMs;
  root.innerHTML = `
  <style>
    :host{all:initial}
    .layer{position:absolute;inset:0;background:radial-gradient(120% 120% at 50% 20%,#2c2c34 0%,#141419 55%,#0b0b0f 100%);
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;
      opacity:1;transition:opacity ${fade}ms ease-out;overflow:hidden;cursor:pointer}
    .layer.fading{opacity:0;pointer-events:none}
    .media{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity 400ms ease-out}
    .media.on{opacity:1}
    .glass{position:absolute;left:50%;transform:translateX(-50%);bottom:12%;
      background:rgba(28,28,34,.55);backdrop-filter:blur(20px) saturate(1.4);-webkit-backdrop-filter:blur(20px) saturate(1.4);
      border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:14px 22px;max-width:80vw;
      color:#f5f5f7;text-align:${cfg.text.align === "left" ? "left" : cfg.text.align === "right" ? "right" : "center"};
      font-size:${cfg.text.fontSize}px;opacity:${cfg.text.opacity};letter-spacing:.02em;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    .mark{position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);width:72px;height:72px;border-radius:22px;
      background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);
      backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);display:flex;align-items:center;justify-content:center;
      color:#f5f5f7;font-size:30px;font-weight:600}
    .hint{position:absolute;right:18px;bottom:16px;color:rgba(245,245,247,.45);font-size:12px}
    .corner{position:absolute;right:0;bottom:0;width:64px;height:64px}
  </style>
  <div class="layer" part="layer">
    <div class="mark" aria-hidden="true">天</div>
    ${cfg.text.content ? `<div class="glass"></div>` : ""}
    <div class="hint">点击或 Esc 跳过</div>
    <div class="corner" title="长按打开设置"></div>
  </div>`;
  const layer = root.querySelector(".layer") as HTMLElement;
  const glass = root.querySelector(".glass") as HTMLElement | null;
  if (glass) glass.textContent = cfg.text.content; // textContent 防注入

  let destroyed = false;
  let mediaEl: HTMLVideoElement | HTMLImageElement | null = null;
  let advanceTimer: any = null;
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
  const playNext = () => {
    if (destroyed || items.length === 0) return;
    index = nextIndex(index, items.length, cfg.loop);
    if (index < 0) return; // once 播完停在最后一帧/文字层
    const item: PlaylistItem = items[index];
    clearMedia();
    const url = `/bootscreen/asset?id=${encodeURIComponent(item.ref)}`;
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
  // 素材异步填充，不阻塞占位展示
  if (items.length) setTimeout(() => { try { playNext(); } catch { /* ignore */ } }, 0);

  return {
    host,
    fadeOut(_ms: number) { try { layer.classList.add("fading"); } catch { /* ignore */ } },
    destroy() {
      if (destroyed) return; destroyed = true;
      clearMedia();
      try { host.remove(); } catch { /* ignore */ }
    },
    setOnAssetFailed(cb) { onAssetFailed = cb; },
  };
}
