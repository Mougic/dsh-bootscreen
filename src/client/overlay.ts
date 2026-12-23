// overlay.ts — 启动过渡层 + 共用元素渲染器（Shadow DOM 隔离，深色磨砂玻璃、大圆角、ease-out）
// 所见即所得：设置页顶部预览画布与启动层共用 renderElements，同一元素布局/样式/裁剪逻辑。
// 首帧落实：createOverlay 同步构建全部元素 DOM（文字内容、媒体 src、布局）后才挂载，
// 快照配置的元素布局在第一帧即呈现，媒体异步解码淡入但占位与文字不等 host/不等定时器。
// 启动层不显示本程序图标；网络元素走 host 缓存路由（安全模式整表忽略 network）；
// 声音与门：元素开关+元素音量+（视频）原声总开关/总音量+非安全模式，默认全关静音。
// 音视频裁剪为保守实现：播放时 seek 到 trimStart、到 trimEnd 停/推进/循环，不改源文件；
// seek 精度受关键帧与解码器影响，非帧精确剪辑（设置页与 README 明示）。
import {
  effectiveEnterAnim, effectiveExitAnim, effectiveExitMs, isElementAudible, nextSceneIndex,
  type BootConfig, type BootElement, type BootScene, type EnterAnim, type ExitAnim, type PlaylistItem,
} from "../core/config.ts";
import { nextIndex } from "../core/playlist.ts";
import { renderTextTemplate } from "../core/text-template.ts";
import { normalizeLang, t } from "./i18n.ts";

export interface OverlayHandle {
  host: HTMLElement;
  fadeOut(ms: number): void;
  /** 当前画面退出动画实际时长（钳制 ≤400ms，reduced-motion 短淡出），销毁定时器据此。 */
  exitDurationMs(): number;
  destroy(): void;
  setOnAssetFailed(cb: () => void): void;
}

/** 纯函数：进/出动画预设 → 起始样式（transform/filter/opacity），ease-out 过渡到恒等/消失。 */
export function animFromStyle(anim: EnterAnim | ExitAnim): string {
  switch (anim) {
    case "slide-up": return "opacity:0;transform:translateY(36px)";
    case "slide-down": return "opacity:0;transform:translateY(36px)";
    case "zoom": return "opacity:0;transform:scale(.94)";
    case "blur": return "opacity:0;filter:blur(14px);transform:scale(1.02)";
    case "fade": return "opacity:0";
    default: return "opacity:1";
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 纯函数：文字位置预设 → CSS 定位（兼容旧调用；元素渲染以 x/y 为准）。 */
export function textPositionCss(position: string): string {
  switch (position) {
    case "top-left": return "left:24px;top:10%";
    case "top-center": return "left:50%;transform:translateX(-50%);top:10%";
    case "top-right": return "right:24px;top:10%";
    case "middle-left": return "left:24px;top:50%;transform:translateY(-50%)";
    case "middle-right": return "right:24px;top:50%;transform:translateY(-50%)";
    case "center": return "left:50%;top:50%;transform:translate(-50%,-50%)";
    case "bottom-left": return "left:24px;bottom:10%";
    case "bottom-right": return "right:24px;bottom:10%";
    case "bottom-center":
    default: return "left:50%;transform:translateX(-50%);bottom:12%";
  }
}

/** 纯函数：填充方式 → object-fit（blur=完整显示+模糊垫底，垫底层单独渲染）。 */
export function mediaObjectFit(fit: string): "cover" | "contain" {
  return fit === "contain" || fit === "blur" ? "contain" : "cover";
}

/** 纯函数：条目/元素播放地址。本地走 asset 路由，网络走缓存路由。 */
export function itemUrl(item: Pick<PlaylistItem, "source" | "ref">): string {
  return item.source === "network"
    ? `/bootscreen/cache?url=${encodeURIComponent(item.ref)}`
    : `/bootscreen/asset?id=${encodeURIComponent(item.ref)}`;
}
export function elementUrl(el: BootElement): string {
  return itemUrl({ source: el.source ?? "local", ref: el.ref ?? "" });
}

/** 纯函数：背景音乐与门（兼容旧调用）。任一关 / 音量 0 / 安全模式 → 静音。 */
export function bgmAudible(cfg: BootConfig, safeMode: boolean): boolean {
  if (safeMode || cfg.safeMode) return false;
  const bgm = cfg.audio.bgm;
  return !!bgm.enabled && !!bgm.ref && bgm.volume > 0;
}

/** 纯函数：裁剪窗口时长（终点 null 时用媒体时长/兜底时长推导），恒 >0。 */
export function trimWindowMs(el: Pick<BootElement, "trimStartMs" | "trimEndMs">, mediaDurationMs?: number): number {
  const start = Math.max(0, el.trimStartMs || 0);
  if (el.trimEndMs !== null && el.trimEndMs !== undefined) return Math.max(1, el.trimEndMs - start);
  if (mediaDurationMs && Number.isFinite(mediaDurationMs) && mediaDurationMs > start)
    return mediaDurationMs - start;
  return 4000;
}
/** 纯函数：当前播放位置是否到达裁剪终点（终点 null 永不到达，靠 ended）。 */
export function reachedTrimEnd(el: Pick<BootElement, "trimEndMs">, currentMs: number): boolean {
  return el.trimEndMs !== null && el.trimEndMs !== undefined && currentMs >= el.trimEndMs;
}

/** 安全模式下可播元素：network 整表忽略（本地优先、安全参数最高优先级）。
 *  elements 缺省取第一画面；cfg.elements 被整体赋新数组（旧直改）时以其为准。 */
export function playableElements(cfg: BootConfig, safeMode: boolean, elements?: BootElement[]): BootElement[] {
  const first = cfg.scenes?.[0]?.elements;
  const els = elements ?? (cfg.elements && first && cfg.elements !== first ? cfg.elements : first ?? cfg.elements ?? []);
  return els.filter((e) => e.visible && (!safeMode || e.source !== "network"));
}

export interface ElementsHandle {
  update(cfg: BootConfig, elements?: BootElement[]): void;
  setSelected(id: string | null): void;
  destroy(): void;
}
export interface RenderElementsOpts {
  safeMode?: boolean;
  /** 编辑模式（设置页预览画布）：可拖动/缩放/旋转、选中框、声音元素显示占位签、不出声。 */
  editable?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onChange?: (el: BootElement) => void;
  onChangeEnd?: (el: BootElement) => void;
  onEditText?: (el: BootElement) => void;
  onAssetFailed?: () => void;
  /** 编辑预览固定展示的 sequence 元素（选中时）；缺省展示第一条。 */
  pinnedSequenceId?: string | null;
  /** 指定画面元素（多画面/设置预览选中画面）；缺省第一画面。 */
  elements?: BootElement[];
}

interface ElNode {
  wrap: HTMLElement;
  inner: HTMLElement | null;
  sig: string;
  el: BootElement;
  restartTimer: ReturnType<typeof setTimeout> | null;
}

export function renderElements(
  container: HTMLElement, cfgIn: BootConfig, opts: RenderElementsOpts = {},
): ElementsHandle {
  let cfg = cfgIn;
  const safeMode = !!opts.safeMode;
  const editable = !!opts.editable;
  let selectedId = opts.selectedId ?? null;
  let destroyed = false;
  const reducedMotion = (() => {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
  })();
  const mediaFade = reducedMotion || editable ? 0 : 400;
  const lang = () => normalizeLang(cfg.language);
  const scale = () => clamp((container.clientWidth || 1280) / 1280, 0.22, 1.4);

  container.classList.add("bs-stage");
  const style = document.createElement("style");
  style.textContent = `
    .bs-stage{position:absolute;inset:0;overflow:hidden}
    .bs-el{position:absolute;box-sizing:border-box}
    .bs-el .bs-media{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
    .bs-el .bs-backdrop{position:absolute;inset:-40px;width:calc(100% + 80px);height:calc(100% + 80px);
      object-fit:cover;filter:blur(48px) brightness(.55);pointer-events:none}
    .bs-text{display:flex;align-items:center;justify-content:center}
    .bs-glass{background:rgba(28,28,34,.55);backdrop-filter:blur(20px) saturate(1.4);
      -webkit-backdrop-filter:blur(20px) saturate(1.4);border:1px solid rgba(255,255,255,.12);
      border-radius:20px;letter-spacing:.02em;box-shadow:0 12px 40px rgba(0,0,0,.35);
      max-width:100%;word-break:break-word;white-space:pre-wrap}
    .bs-audio-chip{display:flex;align-items:center;justify-content:center;gap:6px;height:100%;
      background:rgba(28,28,34,.65);border:1px dashed rgba(255,255,255,.35);border-radius:14px;
      color:#f5f5f7;font-size:12px;padding:6px}
    .bs-el.bs-editable{cursor:grab;touch-action:none}
    .bs-el.bs-editable:active{cursor:grabbing}
    .bs-el.bs-selected{outline:2px solid #0a84ff;outline-offset:2px;border-radius:6px}
    .bs-handle{position:absolute;width:18px;height:18px;border-radius:50%;background:#0a84ff;
      border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);z-index:5;touch-action:none}
    .bs-handle-resize{right:-9px;bottom:-9px;cursor:nwse-resize}
    .bs-handle-rotate{left:50%;top:-30px;transform:translateX(-50%);cursor:grab}
    .bs-handle-rotate::after{content:"";position:absolute;left:50%;top:16px;width:2px;height:14px;
      background:#0a84ff;transform:translateX(-50%)}
  `;
  container.appendChild(style);

  const nodes = new Map<string, ElNode>();
  let sequenceTimer: ReturnType<typeof setTimeout> | null = null;
  let sequenceIndex = -1;
  let failures = 0;

  const sequenceEls = () => playableElements(cfg, safeMode, opts.elements)
    .filter((e) => e.playback === "sequence" && e.kind !== "text" && e.kind !== "audio");
  const currentSequenceId = (): string | null => {
    const seq = sequenceEls();
    if (!seq.length) return null;
    if (editable) {
      const pinned = opts.pinnedSequenceId;
      if (pinned && seq.some((e) => e.id === pinned)) return pinned;
      if (selectedId && seq.some((e) => e.id === selectedId)) return selectedId;
      return seq[0].id;
    }
    return seq[clamp(sequenceIndex, 0, seq.length - 1)]?.id ?? seq[0].id;
  };

  const applyWrapStyle = (node: ElNode, index: number) => {
    const el = node.el;
    const s = scale();
    const isSeq = el.playback === "sequence" && el.kind !== "text" && el.kind !== "audio";
    const showSeq = !isSeq || el.id === currentSequenceId();
    node.wrap.style.cssText =
      `left:${el.x}%;top:${el.y}%;width:${el.w}%;height:${el.h}%;z-index:${index + 1};` +
      `transform:translate(-50%,-50%) rotate(${el.rotation}deg);opacity:${showSeq ? el.opacity : 0};` +
      `display:${showSeq ? "" : "none"};transition:opacity ${mediaFade}ms ease-out;` +
      (el.kind === "audio" && !editable ? "visibility:hidden;" : "");
    node.wrap.classList.toggle("bs-selected", editable && el.id === selectedId);
    node.wrap.classList.toggle("bs-editable", editable);
    const glass = node.wrap.querySelector(".bs-glass") as HTMLElement | null;
    if (glass && el.kind === "text") {
      glass.textContent = renderTextTemplate(el.content ?? "", new Date(), lang());
      glass.style.cssText =
        `color:${el.color ?? "#f5f5f7"};text-align:${el.align ?? "center"};` +
        `font-size:${clamp(el.fontSize ?? 15, 10, 48) * s}px;` +
        `padding:${14 * s}px ${22 * s}px;border-radius:${20 * s}px`;
    }
    const media = node.inner as (HTMLVideoElement | HTMLImageElement | null);
    if (media && (el.kind === "image" || el.kind === "animated" || el.kind === "video")) {
      (media as HTMLElement).style.objectFit = mediaObjectFit(el.fit ?? "cover");
    }
    // 选中手柄（缩放/旋转）仅编辑模式
    node.wrap.querySelectorAll(".bs-handle").forEach((h) => h.remove());
    if (editable && el.id === selectedId) {
      for (const kind of ["resize", "rotate"] as const) {
        const h = document.createElement("div");
        h.className = `bs-handle bs-handle-${kind}`;
        h.dataset.handle = kind;
        h.title = kind === "resize" ? "resize" : "rotate";
        node.wrap.appendChild(h);
      }
    }
  };

  const releaseNode = (node: ElNode) => {
    if (node.restartTimer) { clearTimeout(node.restartTimer); node.restartTimer = null; }
    const m = node.inner as (HTMLVideoElement | HTMLAudioElement | null);
    try { m?.pause?.(); } catch { /* ignore */ }
    try { m?.removeAttribute?.("src"); m?.load?.(); } catch { /* ignore */ }
    node.wrap.remove();
  };

  const failElement = (el: BootElement) => {
    if (destroyed) return;
    const node = nodes.get(el.id);
    if (node) node.wrap.style.display = "none";
    try { opts.onAssetFailed?.(); } catch { /* ignore */ }
    if (!editable && el.playback === "sequence" && el.id === currentSequenceId()) {
      failures += 1;
      if (failures < Math.max(1, sequenceEls().length)) advanceSequence();
    }
  };

  const seekTrimStart = (m: HTMLVideoElement | HTMLAudioElement, el: BootElement) => {
    try {
      const target = (el.trimStartMs || 0) / 1000;
      if (target > 0 && Math.abs(m.currentTime - target) > 0.05) m.currentTime = target;
    } catch { /* seek 失败不阻塞，继续播放 */ }
  };
  const playMedia = (m: HTMLVideoElement | HTMLAudioElement, el: BootElement) => {
    seekTrimStart(m, el);
    try {
      const p = m.play();
      if (p && typeof p.catch === "function") p.catch(() => {
        // 自动播放被拒：强制静音重试一次，仍失败降级隐藏该元素，绝不弹窗
        try {
          m.muted = true;
          if ("volume" in m) m.volume = 0;
          const p2 = m.play();
          p2?.catch?.(() => { if (el.kind !== "audio") failElement(el); });
        } catch { if (el.kind !== "audio") failElement(el); }
      });
    } catch { if (el.kind !== "audio") failElement(el); }
  };

  const buildInner = (node: ElNode) => {
    const el = node.el;
    node.wrap.innerHTML = "";
    node.inner = null;
    if (el.kind === "text") {
      node.wrap.classList.add("bs-text");
      const glass = document.createElement("div");
      glass.className = "bs-glass";
      node.wrap.appendChild(glass);
      node.inner = glass;
      return;
    }
    node.wrap.classList.remove("bs-text");
    const url = elementUrl(el);
    if ((el.kind === "image" || el.kind === "animated") && el.fit === "blur") {
      const bd = document.createElement("img");
      bd.className = "bs-backdrop"; bd.alt = ""; bd.src = url;
      node.wrap.appendChild(bd);
    }
    if (el.kind === "audio") {
      if (editable) {
        const chip = document.createElement("div");
        chip.className = "bs-audio-chip";
        chip.textContent = `♪ ${el.soundEnabled ? Math.round(el.volume * 100) + "%" : "off"}`;
        node.wrap.appendChild(chip);
      }
      const a = document.createElement("audio");
      a.src = url; a.preload = "auto";
      const audible = !editable && isElementAudible(cfg, el, safeMode);
      a.muted = !audible;
      a.volume = audible ? clamp(el.volume, 0, 1) : 0;
      a.loop = el.trimEndMs === null; // 有裁剪终点时靠 timeupdate 回起点循环
      a.addEventListener("loadedmetadata", () => seekTrimStart(a, el), { once: true });
      a.addEventListener("timeupdate", () => {
        if (reachedTrimEnd(el, a.currentTime * 1000)) seekTrimStart(a, el);
      });
      a.addEventListener("ended", () => { if (!destroyed && audible) playMedia(a, el); });
      node.wrap.appendChild(a);
      node.inner = a;
      if (audible) playMedia(a, el); // 编辑预览不出声；启动层过与门才播
      return;
    }
    if (el.kind === "video") {
      const v = document.createElement("video");
      v.className = "bs-media"; v.src = url; v.playsInline = true; v.preload = "auto";
      const audible = !editable && isElementAudible(cfg, el, safeMode);
      v.muted = !audible;
      v.volume = audible ? clamp(Math.min(cfg.audio.volume, el.volume || cfg.audio.volume), 0, 1) : 0;
      const isSeq = el.playback === "sequence";
      v.loop = !isSeq && el.trimEndMs === null;
      v.addEventListener("loadedmetadata", () => seekTrimStart(v, el), { once: true });
      v.addEventListener("timeupdate", () => {
        if (!reachedTrimEnd(el, v.currentTime * 1000)) return;
        if (isSeq && !editable) { if (el.id === currentSequenceId()) advanceSequence(); }
        else seekTrimStart(v, el); // 常驻视频裁剪循环回起点
      });
      v.addEventListener("ended", () => {
        if (destroyed) return;
        if (isSeq && !editable) { if (el.id === currentSequenceId()) advanceSequence(); }
        else if (!v.loop) playMedia(v, el);
      });
      v.addEventListener("error", () => failElement(el), { once: true });
      node.wrap.appendChild(v);
      node.inner = v;
      // 首帧即挂 src 并尝试播放（sequence 非当前条不播，推进时再播）
      if (!isSeq || el.id === currentSequenceId() || editable) playMedia(v, el);
      return;
    }
    // image / animated
    const img = document.createElement("img");
    img.className = "bs-media"; img.alt = ""; img.src = url;
    if (el.kind === "animated") img.dataset.animated = "1";
    img.addEventListener("error", () => failElement(el), { once: true });
    node.wrap.appendChild(img);
    node.inner = img;
    if (el.kind === "animated" && el.playback === "always" && !editable) {
      const stay = Math.max(el.durationMs || 4000, 500);
      const restart = () => {
        if (destroyed || !nodes.has(el.id)) return;
        img.src = url + (url.includes("?") ? "&" : "?") + "_r=" + Date.now();
        node.restartTimer = setTimeout(restart, stay);
      };
      node.restartTimer = setTimeout(restart, stay);
    }
  };

  const scheduleSequence = () => {
    if (sequenceTimer) { clearTimeout(sequenceTimer); sequenceTimer = null; }
    if (destroyed || editable) return;
    const seq = sequenceEls();
    if (seq.length <= 1 && cfg.loop !== "single") {
      // 单条 sequence：视频靠 ended/裁剪循环，动图到时重播，静态图停留
      const only = seq[0];
      if (only?.kind === "animated") {
        sequenceTimer = setTimeout(() => {
          const node = nodes.get(only.id);
          const img = node?.inner as HTMLImageElement | null;
          if (img) img.src = elementUrl(only) + (elementUrl(only).includes("?") ? "&" : "?") + "_r=" + Date.now();
          scheduleSequence();
        }, Math.max(only.durationMs || 4000, 500));
      }
      return;
    }
    const cur = seq[clamp(sequenceIndex, 0, seq.length - 1)];
    if (!cur) return;
    if (cur.kind === "video" && cur.trimEndMs === null && !(cur.durationMs && cfg.loop !== "single")) return;
    const stay = cur.kind === "video"
      ? Math.min(trimWindowMs(cur), Math.max(cur.durationMs || trimWindowMs(cur), 500))
      : Math.max(cur.durationMs || 4000, 500);
    sequenceTimer = setTimeout(() => advanceSequence(), stay);
  };

  function advanceSequence() {
    if (destroyed || editable) return;
    const seq = sequenceEls();
    if (!seq.length) return;
    const next = nextIndex(sequenceIndex, seq.length, cfg.loop);
    if (next < 0) return; // once 播完停在最后一帧
    const prevId = seq[clamp(sequenceIndex, 0, seq.length - 1)]?.id;
    sequenceIndex = next;
    failures = 0;
    sync();
    // 交叉淡化：旧条淡出后隐藏（sync 已隐藏时用 opacity 过渡兜底，reduced-motion 直接切换）
    if (prevId && prevId !== seq[next].id && mediaFade > 0) {
      const prev = nodes.get(prevId);
      if (prev) {
        prev.wrap.style.display = "";
        prev.wrap.style.opacity = "0";
        setTimeout(() => { if (!destroyed && prev.el.id !== currentSequenceId()) prev.wrap.style.display = "none"; }, mediaFade);
      }
    }
    const node = nodes.get(seq[next].id);
    const media = node?.inner as HTMLVideoElement | null;
    if (media && seq[next].kind === "video") playMedia(media, seq[next]);
    scheduleSequence();
  }

  const attachEditable = (node: ElNode) => {
    if (!editable) return;
    node.wrap.addEventListener("pointerdown", (e) => {
      const el = node.el;
      opts.onSelect?.(el.id);
      selectedId = el.id;
      sync();
      const handle = (e.target as HTMLElement).dataset?.handle;
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const startX = e.clientX, startY = e.clientY;
      const orig = { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
      const cx = rect.left + (el.x / 100) * rect.width;
      const cy = rect.top + (el.y / 100) * rect.height;
      const startAngle = Math.atan2(startY - cy, startX - cx) * 180 / Math.PI;
      try { node.wrap.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault(); e.stopPropagation();
      const move = (ev: PointerEvent) => {
        const dxPct = ((ev.clientX - startX) / rect.width) * 100;
        const dyPct = ((ev.clientY - startY) / rect.height) * 100;
        if (handle === "resize") {
          el.w = clamp(orig.w + dxPct * 2, 2, 100);
          el.h = clamp(orig.h + dyPct * 2, 2, 100);
        } else if (handle === "rotate") {
          const ang = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI;
          let r = orig.rotation + (ang - startAngle);
          while (r > 180) r -= 360;
          while (r < -180) r += 360;
          el.rotation = Math.round(r);
        } else {
          el.x = clamp(orig.x + dxPct, 0, 100);
          el.y = clamp(orig.y + dyPct, 0, 100);
        }
        const idx = playableElements(cfg, safeMode, opts.elements).findIndex((x) => x.id === el.id);
        applyWrapStyle(node, Math.max(0, idx));
        opts.onChange?.(el);
      };
      const up = () => {
        node.wrap.removeEventListener("pointermove", move);
        node.wrap.removeEventListener("pointerup", up);
        opts.onChangeEnd?.(el);
      };
      node.wrap.addEventListener("pointermove", move);
      node.wrap.addEventListener("pointerup", up);
    });
    node.wrap.addEventListener("dblclick", (e) => {
      if (node.el.kind === "text") { e.preventDefault(); e.stopPropagation(); opts.onEditText?.(node.el); }
    });
  };

  function sync() {
    if (destroyed) return;
    const els = playableElements(cfg, safeMode, opts.elements);
    const seq = sequenceEls();
    if (sequenceIndex < 0 && seq.length) sequenceIndex = 0;
    if (sequenceIndex >= seq.length) sequenceIndex = Math.max(0, seq.length - 1);
    const seen = new Set<string>();
    els.forEach((el, index) => {
      seen.add(el.id);
      let node = nodes.get(el.id);
      const sig = `${el.kind}|${el.source ?? ""}|${el.ref ?? ""}|${el.fit ?? ""}`;
      if (!node) {
        const wrap = document.createElement("div");
        wrap.className = "bs-el";
        wrap.dataset.elementId = el.id;
        wrap.dataset.elementKind = el.kind;
        container.appendChild(wrap);
        node = { wrap, inner: null, sig: "", el, restartTimer: null };
        nodes.set(el.id, node);
        attachEditable(node);
      }
      node.el = el;
      if (node.sig !== sig) {
        if (node.restartTimer) { clearTimeout(node.restartTimer); node.restartTimer = null; }
        node.sig = sig;
        buildInner(node);
      } else if (el.kind === "audio" && editable) {
        const chip = node.wrap.querySelector(".bs-audio-chip");
        if (chip) chip.textContent = `♪ ${el.soundEnabled ? Math.round(el.volume * 100) + "%" : "off"}`;
      }
      applyWrapStyle(node, index);
    });
    for (const [id, node] of [...nodes]) {
      if (!seen.has(id)) { releaseNode(node); nodes.delete(id); }
    }
  }

  sync(); // 首帧同步构建：元素布局/文字/媒体 src 立即就位
  scheduleSequence();

  return {
    update(next: BootConfig, elements?: BootElement[]) {
      cfg = next;
      if (elements) opts.elements = elements;
      sync();
    },
    setSelected(id: string | null) { selectedId = id; sync(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (sequenceTimer) clearTimeout(sequenceTimer);
      for (const node of nodes.values()) releaseNode(node);
      nodes.clear();
      style.remove();
    },
  };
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
  const lang = normalizeLang(cfg.language);
  root.innerHTML = `
  <style>
    :host{all:initial}
    .layer{position:absolute;inset:0;background:radial-gradient(120% 120% at 50% 20%,#2c2c34 0%,#141419 55%,#0b0b0f 100%);
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;
      opacity:1;transition:opacity ${fade}ms ease-out;overflow:hidden;cursor:pointer}
    .layer.fading{opacity:0;pointer-events:none}
    .progress{position:absolute;left:0;bottom:0;height:2px;width:0;background:rgba(245,245,247,.55);z-index:60}
    .progress.done{transition:width 160ms ease-out !important;width:100% !important}
    .hint{position:absolute;right:18px;bottom:16px;color:rgba(245,245,247,.45);font-size:12px;z-index:60}
  </style>
  <div class="layer" part="layer">
    <div class="stage-host" style="position:absolute;inset:0"></div>
    <div class="hint"></div>
    ${cfg.display?.progressLine !== false ? `<div class="progress"></div>` : ""}
  </div>`;
  const layer = root.querySelector(".layer") as HTMLElement;
  const stageHost = root.querySelector(".stage-host") as HTMLElement;
  const hint = root.querySelector(".hint") as HTMLElement | null;
  if (hint) hint.textContent = t(lang, "skipHint");
  const progressEl = root.querySelector(".progress") as HTMLElement | null;
  if (progressEl) {
    progressEl.style.transition = `width ${Math.max(1, cfg.timing.fallbackMs)}ms linear`;
    requestAnimationFrame(() => { progressEl.style.width = "100%"; });
  }

  let destroyed = false;
  let onAssetFailed: (() => void) | null = null;
  // 多画面：每画面一个绝对定位层，顺序循环/单场景/播完停，画面间交叉淡化；
  // 快照首帧同步渲染第一画面全部元素（文字/图像/影音/动图/视频布局），不等 host、不等定时器。
  // 内容区全覆盖同色融合：层铺满 web 内容区并与标题栏同为深色磨砂；原生窗口按钮在 web
  // 内容之外，插件不覆盖（覆盖会困住用户，违背可跳过原则）。
  const scenes: BootScene[] = cfg.scenes?.length ? cfg.scenes : [];
  let sceneIndex = 0;
  let sceneTimer: ReturnType<typeof setTimeout> | null = null;
  const sceneLayers: Array<{ host: HTMLElement; handle: ReturnType<typeof renderElements> }> = [];

  const mountScene = (idx: number, animateIn: boolean) => {
    const scene = scenes[idx];
    const host = document.createElement("div");
    host.className = "scene-layer";
    host.dataset.sceneId = scene?.id ?? "";
    host.style.cssText = "position:absolute;inset:0;transition:opacity 400ms ease-out,transform 400ms ease-out,filter 400ms ease-out;";
    stageHost.appendChild(host);
    const handle = renderElements(host, cfg, {
      safeMode,
      elements: scene?.elements,
      onAssetFailed: () => { try { onAssetFailed?.(); } catch { /* ignore */ } },
    });
    const entry = { host, handle };
    sceneLayers.push(entry);
    if (animateIn && scene) {
      const anim = effectiveEnterAnim(scene.enterAnim, reducedMotion);
      const ms = reducedMotion ? Math.min(scene.enterMs, 80) : scene.enterMs;
      if (anim !== "none" && ms > 0) {
        host.style.transition = "none";
        host.style.cssText += animFromStyle(anim) + ";";
        // 下一帧过渡到恒等（ease-out）；首帧 DOM 已同步就位，动画不阻塞挂载
        requestAnimationFrame(() => {
          if (destroyed) return;
          host.style.transition = `opacity ${ms}ms ease-out,transform ${ms}ms ease-out,filter ${ms}ms ease-out`;
          host.style.opacity = "1";
          host.style.transform = "";
          host.style.filter = "";
        });
      }
    }
    return entry;
  };

  const scheduleScene = () => {
    if (sceneTimer) { clearTimeout(sceneTimer); sceneTimer = null; }
    if (destroyed || scenes.length <= 1) return;
    const next = nextSceneIndex(sceneIndex, scenes.length, cfg.scenePlayMode ?? "loop");
    if (next < 0) return; // single/once 播完停
    const stay = Math.max(500, scenes[sceneIndex]?.durationMs ?? 4000);
    sceneTimer = setTimeout(() => {
      if (destroyed) return;
      const prev = sceneLayers[sceneLayers.length - 1];
      const prevScene = scenes[sceneIndex];
      sceneIndex = next;
      mountScene(next, true);
      // 旧画面走其退出动画交叉淡化后销毁（≤400ms，不拖延整层终止语义）
      if (prev && prevScene) {
        const anim = effectiveExitAnim(prevScene.exitAnim, reducedMotion);
        const ms = effectiveExitMs(prevScene, reducedMotion, fade);
        prev.host.style.transition = `opacity ${ms}ms ease-out,transform ${ms}ms ease-out,filter ${ms}ms ease-out`;
        prev.host.style.cssText += animFromStyle(anim === "none" ? "fade" : anim) + ";";
        setTimeout(() => {
          prev.handle.destroy();
          try { prev.host.remove(); } catch { /* ignore */ }
          const at = sceneLayers.indexOf(prev);
          if (at >= 0) sceneLayers.splice(at, 1);
        }, ms + 60);
      }
      scheduleScene();
    }, stay);
  };

  mountScene(0, true);
  scheduleScene();

  return {
    host,
    exitDurationMs() {
      return effectiveExitMs(scenes[sceneIndex], reducedMotion, fade);
    },
    fadeOut(ms: number) {
      try {
        // 就绪/硬上限终止走当前画面退出动画，时长钳制 ≤400ms 开始消失，硬上限不被拖延
        const scene = scenes[sceneIndex];
        const d = Math.min(ms, effectiveExitMs(scene, reducedMotion, fade));
        const anim = scene ? effectiveExitAnim(scene.exitAnim, reducedMotion) : "fade";
        layer.style.transition = `opacity ${Math.max(0, d)}ms ease-out,transform ${Math.max(0, d)}ms ease-out,filter ${Math.max(0, d)}ms ease-out`;
        progressEl?.classList.add("done");
        layer.classList.add("fading");
        if (anim === "slide-down") layer.style.transform = "translateY(36px)";
        else if (anim === "zoom") layer.style.transform = "scale(.94)";
      } catch { /* ignore */ }
    },
    destroy() {
      if (destroyed) return; destroyed = true;
      if (sceneTimer) clearTimeout(sceneTimer);
      for (const l of sceneLayers) { l.handle.destroy(); try { l.host.remove(); } catch { /* ignore */ } }
      sceneLayers.length = 0;
      try { host.remove(); } catch { /* ignore */ }
    },
    setOnAssetFailed(cb) { onAssetFailed = cb; },
  };
}
