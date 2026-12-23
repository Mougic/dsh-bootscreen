// config.ts — 配置 schema v3（多画面场景模型）、默认值、校验/钳制、旧配置迁移、导入导出（纯逻辑）
// v3 场景模型：scenes[{id,name,durationMs,enterAnim,exitAnim,enterMs,exitMs,elements}] 为权威展示模型，
// 每画面独立元素/时长/进出动画，顺序循环/单场景/播完停（scenePlayMode）。
// elements 保留为 scenes[0].elements 的同引用镜像（旧 client/host 诊断/清孤儿仍可读）；
// playlist/text/audio.bgm/display.fit 为兼容派生字段，由第一画面元素派生回写。
// v2（单画布 elements）自动迁移为单场景；v1（无 elements）先迁元素再成单场景：
// 播放列表→sequence 媒体元素、文字→text 元素、背景音乐→audio 元素。导入 v1/v2/v3 均可，导出恒 v3。
export type LoopMode = "list" | "single" | "once";
export type Language = "zh-CN" | "en";
/** 悬浮入口档位：never=默认不显示（官方「天幕」子按钮 + Alt+Shift+B 为主入口）；
 *  always=悬浮按钮常显（设置里开启）；auto=官方子按钮注入失败时才回退显示（v2 显式保留）。 */
export type EntryMode = "auto" | "always" | "never";
/** 文字位置九宫格预设（v0.4 起补 middle-left/middle-right，旧 7 预设全部保留兼容）。 */
export type TextPosition =
  | "top-left" | "top-center" | "top-right"
  | "middle-left" | "center" | "middle-right"
  | "bottom-left" | "bottom-center" | "bottom-right";
export type TextAlign = "left" | "center" | "right";
export const TEXT_POSITIONS: readonly TextPosition[] = [
  "top-left", "top-center", "top-right",
  "middle-left", "center", "middle-right",
  "bottom-left", "bottom-center", "bottom-right",
];
export const TEXT_ALIGNS: readonly TextAlign[] = ["left", "center", "right"];
/** 素材填充：cover 裁切铺满 / contain 完整显示 / blur 完整显示+模糊垫底（图片）。 */
export type MediaFit = "cover" | "contain" | "blur";
export const MEDIA_FITS: readonly MediaFit[] = ["cover", "contain", "blur"];
export interface PlaylistItem {
  id: string;
  kind: "video" | "image";
  source: "local" | "network";
  ref: string;
  durationMs: number;
  muted: boolean;
  /** 动图（GIF/动画 WebP/APNG）；旧配置缺省为静态图。 */
  animated?: boolean;
}

/** 元素类型：文字/图片/动图/视频/声音。动图与图片同走 <img> 原生逐帧，单列便于编辑器区分。 */
export type ElementKind = "text" | "image" | "animated" | "video" | "audio";
export const ELEMENT_KINDS: readonly ElementKind[] = ["text", "image", "animated", "video", "audio"];
/** sequence=轮播组（同一时刻只展示一条，旧播放列表语义）；always=常驻同屏组合。 */
export type ElementPlayback = "sequence" | "always";
export interface BootElement {
  id: string;
  kind: ElementKind;
  /** 中心点坐标，画布百分比 0–100（预览拖动与启动层共用，所见即所得）。 */
  x: number; y: number;
  /** 尺寸，画布百分比（宽 2–100、高 2–100）；文字高为最小高度语义，内容可撑高。 */
  w: number; h: number;
  /** 旋转角度 -180–180。 */
  rotation: number;
  opacity: number;
  visible: boolean;
  playback: ElementPlayback;
  // 文字
  content?: string;
  color?: string;
  fontSize?: number;
  align?: TextAlign;
  // 媒体引用（image/animated/video/audio）
  source?: "local" | "network";
  ref?: string;
  fit?: MediaFit;
  /** 图片/动图停留（sequence）或重播周期（always 动图）；毫秒。 */
  durationMs?: number;
  /** 音视频裁剪起止（毫秒）：播放时 seek 到起点、到终点停/推进/循环，不改源文件。
   *  trimEndMs=null 表示到结尾。边界：seek 精度受关键帧/解码器影响，非帧精确剪辑。 */
  trimStartMs: number;
  trimEndMs: number | null;
  /** 声音元素/视频原声开关，默认关；与总开关/音量/安全模式构成与门（默认静音不破）。 */
  soundEnabled: boolean;
  volume: number;
}
export const MAX_ELEMENTS = 100; // 单画面元素上限
export const MAX_SCENES = 10;
export const MAX_TOTAL_ELEMENTS = 100; // 全部画面元素总上限（钳制防卡死）

/** 画面级进入动画预设（v0.4，元素级动画列 v0.5）。 */
export type EnterAnim = "none" | "fade" | "slide-up" | "zoom" | "blur";
export const ENTER_ANIMS: readonly EnterAnim[] = ["none", "fade", "slide-up", "zoom", "blur"];
/** 画面级退出动画预设。 */
export type ExitAnim = "none" | "fade" | "slide-down" | "zoom";
export const EXIT_ANIMS: readonly ExitAnim[] = ["none", "fade", "slide-down", "zoom"];
/** 多画面播放方式：loop 顺序循环 / single 只播第一画面 / once 播完停在最后一画面。 */
export type ScenePlayMode = "loop" | "single" | "once";
export const SCENE_PLAY_MODES: readonly ScenePlayMode[] = ["loop", "single", "once"];

export interface BootScene {
  id: string;
  name: string;
  /** 本画面停留时长（毫秒），独立于元素轮播时长。 */
  durationMs: number;
  enterAnim: EnterAnim;
  exitAnim: ExitAnim;
  /** 进入/退出动画时长 0–1000ms，ease-out。 */
  enterMs: number;
  exitMs: number;
  elements: BootElement[];
}

export function makeScene(over: Partial<BootScene> = {}): BootScene {
  return {
    id: "scene-1", name: "画面 1", durationMs: 4000,
    enterAnim: "fade", exitAnim: "fade", enterMs: 300, exitMs: 320,
    elements: [makeTextElement()],
    ...over,
  };
}

/** 纯函数：下一画面索引。loop 循环、once 播完停（-1）、single 不推进（-1）。 */
export function nextSceneIndex(current: number, count: number, mode: ScenePlayMode): number {
  if (count <= 1 || mode === "single") return -1;
  if (current + 1 < count) return current + 1;
  return mode === "loop" ? 0 : -1;
}

/** 纯函数：就绪/硬上限终止时退出动画实际时长——钳制 ≤400ms 开始并完成消失，
 *  硬上限不被动画拖延；reduced-motion 降为短淡出。 */
export function effectiveExitMs(scene: Pick<BootScene, "exitAnim" | "exitMs"> | null | undefined,
  reducedMotion = false, fallbackMs = 320): number {
  if (reducedMotion) return 80;
  if (!scene) return Math.min(400, Math.max(0, fallbackMs));
  if (scene.exitAnim === "none") return 0;
  return Math.min(400, Math.max(0, scene.exitMs));
}

/** 纯函数：reduced-motion 时进出动画一律降为淡入淡出。 */
export function effectiveEnterAnim(anim: EnterAnim, reducedMotion: boolean): EnterAnim {
  return reducedMotion && anim !== "none" ? "fade" : anim;
}
export function effectiveExitAnim(anim: ExitAnim, reducedMotion: boolean): ExitAnim {
  return reducedMotion && anim !== "none" ? "fade" : anim;
}

export interface BootConfig {
  schemaVersion: 3;
  enabled: boolean;
  safeMode: boolean;
  language: Language;
  entryMode: EntryMode;
  /** 与 entryMode 同步的兼容字段：entryMode!=="never" 时为 true。 */
  showSettingsEntry: boolean;
  faviconSync: boolean;
  timing: { fallbackMs: number; hardLimitMs: number; minShowMs: number; fadeOutMs: number };
  /** 多画面（权威）；elements 为 scenes[0].elements 同引用镜像。 */
  scenes: BootScene[];
  scenePlayMode: ScenePlayMode;
  elements: BootElement[];
  playlist: PlaylistItem[];
  loop: LoopMode;
  audio: { volume: number; videoSound: boolean; bgm: { enabled: boolean; ref: string | null; volume: number } };
  text: { content: string; position: TextPosition; fontSize: number; opacity: number; align: TextAlign };
  display: { fit: MediaFit; progressLine: boolean };
  cache: { enabled: boolean; maxBytes: number };
  readiness: { domSelectors: string[]; probeIntervalMs: number };
}

/** 文字位置预设 → 元素中心坐标（与旧 overlay 定位近似一致）。 */
export function textPositionToXY(position: string): { x: number; y: number } {
  switch (position) {
    case "top-left": return { x: 18, y: 12 };
    case "top-center": return { x: 50, y: 12 };
    case "top-right": return { x: 82, y: 12 };
    case "middle-left": return { x: 18, y: 50 };
    case "middle-right": return { x: 82, y: 50 };
    case "center": return { x: 50, y: 50 };
    case "bottom-left": return { x: 18, y: 88 };
    case "bottom-right": return { x: 82, y: 88 };
    case "bottom-center":
    default: return { x: 50, y: 86 };
  }
}
/** 元素坐标 → 最近位置预设（派生兼容字段用）。 */
export function xyToTextPosition(x: number, y: number): TextPosition {
  let best: TextPosition = "bottom-center"; let bestD = Infinity;
  for (const pos of TEXT_POSITIONS) {
    const p = textPositionToXY(pos);
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bestD) { bestD = d; best = pos; }
  }
  return best;
}

export function makeTextElement(over: Partial<BootElement> = {}): BootElement {
  return {
    id: "el-text", kind: "text", x: 50, y: 86, w: 70, h: 10, rotation: 0, opacity: 0.85,
    visible: true, playback: "always", content: "正在启动 DSH…", color: "#f5f5f7",
    fontSize: 15, align: "center", trimStartMs: 0, trimEndMs: null, soundEnabled: false, volume: 0,
    ...over,
  };
}
export function makeMediaElement(
  kind: Exclude<ElementKind, "text">, source: "local" | "network", ref: string,
  over: Partial<BootElement> = {},
): BootElement {
  return {
    id: `el-${ref.slice(0, 40)}`, kind, x: 50, y: 50, w: 100, h: 100, rotation: 0, opacity: 1,
    visible: true, playback: kind === "audio" ? "always" : "sequence",
    source, ref, fit: "cover", durationMs: 4000,
    trimStartMs: 0, trimEndMs: null, soundEnabled: false, volume: 0,
    ...over,
  };
}

export const DEFAULT_CONFIG: BootConfig = {
  schemaVersion: 3,
  enabled: true,
  safeMode: false,
  language: "zh-CN",
  entryMode: "never", // 悬浮入口默认不显示：官方子按钮 + Alt+Shift+B 为主入口
  showSettingsEntry: false,
  faviconSync: false,
  timing: { fallbackMs: 4000, hardLimitMs: 8000, minShowMs: 600, fadeOutMs: 320 },
  scenes: [makeScene()],
  scenePlayMode: "loop",
  elements: [], // defaultConfig() 内与 scenes[0].elements 同引用对齐
  playlist: [],
  loop: "list",
  audio: { volume: 0, videoSound: false, bgm: { enabled: false, ref: null, volume: 0 } },
  text: { content: "正在启动 DSH…", position: "bottom-center", fontSize: 15, opacity: 0.85, align: "center" },
  display: { fit: "cover", progressLine: true },
  cache: { enabled: true, maxBytes: 200 * 1024 * 1024 },
  readiness: { domSelectors: [], probeIntervalMs: 250 },
};

export function defaultConfig(): BootConfig {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as BootConfig;
  cfg.elements = cfg.scenes[0].elements; // 镜像同引用：改一处两处一致
  return cfg;
}

/** 全部画面元素（清孤儿/诊断/上限统计用）。 */
export function allElements(cfg: BootConfig): BootElement[] {
  return (cfg.scenes ?? []).flatMap((s) => s.elements ?? []);
}

/** 快照体积上限（字节，JSON 长度近似）：超限降级只保留第一画面首帧，仍超限放弃快照。 */
export const SNAPSHOT_MAX_BYTES = 256 * 1024;
export function degradeConfigForSnapshot(cfg: BootConfig, maxBytes = SNAPSHOT_MAX_BYTES): BootConfig | null {
  const size = (c: BootConfig) => JSON.stringify(c).length;
  if (size(cfg) <= maxBytes) return cfg;
  const first = cfg.scenes?.[0];
  if (!first) return null;
  const degraded: BootConfig = { ...cfg, scenes: [first], elements: first.elements };
  return size(degraded) <= maxBytes ? degraded : null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const numOr = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** 颜色校验：#rgb / #rrggbb（小写归一化），非法返回 null。 */
export function normalizeColor(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(v.trim());
  if (!m) return null;
  const hex = m[1].toLowerCase();
  return "#" + (hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex);
}

/** 裁剪区间校验：起点 ≥0；终点 null=到结尾，否则必须 > 起点。 */
export function isValidTrim(startMs: number, endMs: number | null): boolean {
  if (!Number.isFinite(startMs) || startMs < 0) return false;
  if (endMs === null) return true;
  return Number.isFinite(endMs) && endMs > startMs;
}

/** 旧配置（v1：文字+播放列表+BGM）→ 元素数组。顺序：媒体轮播组在下、声音、文字在上。 */
export function migrateLegacyToElements(cfg: BootConfig): BootElement[] {
  const els: BootElement[] = cfg.playlist.map((item) => makeMediaElement(
    item.kind === "video" ? "video" : item.animated ? "animated" : "image",
    item.source, item.ref,
    {
      id: `el-${item.id}`.slice(0, 80),
      fit: cfg.display.fit, durationMs: item.durationMs,
      soundEnabled: item.kind === "video" ? !item.muted : false,
      volume: item.kind === "video" && !item.muted ? Math.max(cfg.audio.volume, 0) : 0,
    },
  ));
  if (cfg.audio.bgm.ref) {
    els.push(makeMediaElement("audio", /^https:\/\//i.test(cfg.audio.bgm.ref) ? "network" : "local",
      cfg.audio.bgm.ref, {
        id: "el-bgm", x: 92, y: 8, w: 12, h: 8,
        soundEnabled: cfg.audio.bgm.enabled, volume: cfg.audio.bgm.volume,
      }));
  }
  const xy = textPositionToXY(cfg.text.position);
  els.push(makeTextElement({
    x: xy.x, y: xy.y, content: cfg.text.content, fontSize: cfg.text.fontSize,
    opacity: cfg.text.opacity, align: cfg.text.align,
  }));
  return els;
}

/** elements → 兼容派生字段（playlist/text/bgm/display.fit/showSettingsEntry）原地回写。
 *  派生源为第一画面；若 cfg.elements 被整体赋新数组（旧代码直改），先同步回第一画面。 */
export function deriveLegacyFromElements(cfg: BootConfig): BootConfig {
  if (!cfg.scenes?.length) cfg.scenes = [makeScene({ elements: cfg.elements ?? [] })];
  if (cfg.elements && cfg.elements !== cfg.scenes[0].elements) cfg.scenes[0].elements = cfg.elements;
  cfg.elements = cfg.scenes[0].elements;
  cfg.playlist = cfg.elements
    .filter((e) => e.playback === "sequence" && e.kind !== "text" && e.kind !== "audio" && e.ref)
    .map((e) => ({
      id: e.id.replace(/^el-/, "") || e.id,
      kind: e.kind === "video" ? "video" as const : "image" as const,
      source: e.source ?? "local", ref: e.ref as string,
      durationMs: e.durationMs ?? 4000,
      muted: !(e.kind === "video" && e.soundEnabled),
      animated: e.kind === "animated",
    }));
  const text = cfg.elements.find((e) => e.kind === "text");
  if (text) {
    cfg.text = {
      content: text.content ?? "", position: xyToTextPosition(text.x, text.y),
      fontSize: text.fontSize ?? 15, opacity: text.opacity, align: text.align ?? "center",
    };
  }
  const bgm = cfg.elements.find((e) => e.kind === "audio");
  cfg.audio.bgm = bgm && bgm.ref
    ? { enabled: bgm.soundEnabled, ref: bgm.ref, volume: bgm.volume }
    : { enabled: false, ref: null, volume: 0 };
  const firstMedia = cfg.elements.find((e) => e.kind !== "text" && e.kind !== "audio" && e.fit);
  if (firstMedia?.fit) cfg.display.fit = firstMedia.fit;
  cfg.showSettingsEntry = cfg.entryMode !== "never";
  return cfg;
}


/** 兼容旧代码直改 legacy 字段：input 的 text/playlist/bgm/fit 与 elements 派生值不一致时，
 *  视为旧字段编辑并应用回元素。设置页保存/导出前已 deriveLegacyFromElements，元素编辑不被回滚。 */
function applyLegacyDiffs(cfg: BootConfig, input: Record<string, unknown>): void {
  const before = JSON.parse(JSON.stringify(cfg)) as BootConfig;
  deriveLegacyFromElements(before);
  if (isObj(input.text)) {
    const t = cfg.text;
    const diff = t.content !== before.text.content || t.fontSize !== before.text.fontSize ||
      t.opacity !== before.text.opacity || t.align !== before.text.align ||
      t.position !== before.text.position;
    if (diff) {
      let el = cfg.elements.find((e) => e.kind === "text");
      if (!el) { el = makeTextElement(); cfg.elements.push(el); }
      el.content = t.content; el.fontSize = t.fontSize; el.opacity = t.opacity; el.align = t.align;
      if (t.position !== before.text.position) {
        const xy = textPositionToXY(t.position); el.x = xy.x; el.y = xy.y;
      }
    }
  }
  if (Array.isArray(input.playlist) &&
      JSON.stringify(cfg.playlist) !== JSON.stringify(before.playlist)) {
    const seq: BootElement[] = cfg.playlist.map((item) => {
      const kind = item.kind === "video" ? "video" as const : item.animated ? "animated" as const : "image" as const;
      const found = cfg.elements.find((e) => e.id === `el-${item.id}`) ??
        cfg.elements.find((e) => e.playback === "sequence" && e.ref === item.ref && e.kind === kind);
      if (found) {
        Object.assign(found, {
          kind, source: item.source, ref: item.ref, durationMs: item.durationMs,
          soundEnabled: item.kind === "video" ? !item.muted : false, playback: "sequence" as const,
        });
        return found;
      }
      return makeMediaElement(kind, item.source, item.ref, {
        id: `el-${item.id}`.slice(0, 80), fit: cfg.display.fit, durationMs: item.durationMs,
        soundEnabled: item.kind === "video" ? !item.muted : false,
      });
    });
    const rest = cfg.elements.filter((e) => !seq.includes(e) &&
      !(e.playback === "sequence" && e.kind !== "text" && e.kind !== "audio"));
    cfg.elements = [...seq, ...rest];
  }
  if (isObj(input.audio) && isObj(input.audio.bgm) &&
      JSON.stringify(cfg.audio.bgm) !== JSON.stringify(before.audio.bgm)) {
    const idx = cfg.elements.findIndex((e) => e.kind === "audio");
    if (!cfg.audio.bgm.ref) { if (idx >= 0) cfg.elements.splice(idx, 1); }
    else if (idx >= 0) {
      Object.assign(cfg.elements[idx], {
        source: /^https:\/\//i.test(cfg.audio.bgm.ref) ? "network" : "local",
        ref: cfg.audio.bgm.ref, soundEnabled: cfg.audio.bgm.enabled, volume: cfg.audio.bgm.volume,
      });
    } else {
      cfg.elements.push(makeMediaElement("audio",
        /^https:\/\//i.test(cfg.audio.bgm.ref) ? "network" : "local", cfg.audio.bgm.ref, {
          id: "el-bgm", x: 92, y: 8, w: 12, h: 8,
          soundEnabled: cfg.audio.bgm.enabled, volume: cfg.audio.bgm.volume,
        }));
    }
  }
  if (isObj(input.display) && cfg.display.fit !== before.display.fit) {
    cfg.elements.forEach((e) => { if (e.kind !== "text" && e.kind !== "audio") e.fit = cfg.display.fit; });
  }
  // 旧字段直改只作用于第一画面（兼容语义），同步镜像
  if (cfg.scenes?.length) cfg.scenes[0].elements = cfg.elements;
}

export interface ValidateResult { ok: boolean; config: BootConfig; errors: string[] }

function validateElement(raw: unknown, i: number, errors: string[]): BootElement | null {
  if (!isObj(raw)) { errors.push(`elements[${i}]:not-object`); return null; }
  if (!(ELEMENT_KINDS as readonly string[]).includes(raw.kind as string)) {
    errors.push(`elements[${i}].kind:invalid`); return null;
  }
  const kind = raw.kind as ElementKind;
  const el: BootElement = {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : `el-${i}`,
    kind,
    x: clamp(numOr(raw.x, 50), 0, 100),
    y: clamp(numOr(raw.y, 50), 0, 100),
    w: clamp(numOr(raw.w, kind === "text" ? 70 : 100), 2, 100),
    h: clamp(numOr(raw.h, kind === "text" ? 10 : 100), 2, 100),
    rotation: clamp(numOr(raw.rotation, 0), -180, 180),
    opacity: clamp(numOr(raw.opacity, 1), 0, 1),
    visible: raw.visible !== false,
    playback: raw.playback === "always" || raw.playback === "sequence"
      ? raw.playback : (kind === "text" || kind === "audio" ? "always" : "sequence"),
    trimStartMs: Math.round(clamp(numOr(raw.trimStartMs, 0), 0, 3600_000)),
    trimEndMs: raw.trimEndMs === null || raw.trimEndMs === undefined
      ? null : Math.round(clamp(numOr(raw.trimEndMs, NaN), 0, 3600_000)),
    soundEnabled: raw.soundEnabled === true, // 默认关：只有显式 true 才可能出声
    volume: clamp(numOr(raw.volume, 0), 0, 1),
  };
  if (raw.x !== undefined && typeof raw.x !== "number") errors.push(`elements[${i}].x:not-number`);
  if (raw.y !== undefined && typeof raw.y !== "number") errors.push(`elements[${i}].y:not-number`);
  if (raw.opacity !== undefined && typeof raw.opacity !== "number") errors.push(`elements[${i}].opacity:not-number`);
  if (!isValidTrim(el.trimStartMs, el.trimEndMs)) errors.push(`elements[${i}].trim:invalid-range`);
  if (kind === "text") {
    el.content = typeof raw.content === "string" ? raw.content.slice(0, 200) : "";
    if (raw.content !== undefined && typeof raw.content !== "string") errors.push(`elements[${i}].content:not-string`);
    const color = raw.color === undefined ? "#f5f5f7" : normalizeColor(raw.color);
    if (color === null) { errors.push(`elements[${i}].color:invalid`); el.color = "#f5f5f7"; }
    else el.color = color;
    el.fontSize = clamp(numOr(raw.fontSize, 15), 10, 48);
    el.align = (TEXT_ALIGNS as readonly string[]).includes(raw.align as string)
      ? raw.align as TextAlign : "center";
    if (raw.align !== undefined && el.align !== raw.align) errors.push(`elements[${i}].align:invalid`);
    el.soundEnabled = false; el.volume = 0;
  } else {
    const source = raw.source === "local" || raw.source === "network" ? raw.source : null;
    if (!source || typeof raw.ref !== "string" || !raw.ref) {
      errors.push(`elements[${i}]:invalid-media`); return null;
    }
    if (source === "network" && !isAllowedNetworkRef(raw.ref)) {
      errors.push(`elements[${i}]:network-ref-not-allowed`); return null;
    }
    el.source = source;
    el.ref = raw.ref.slice(0, 2048);
    el.fit = (MEDIA_FITS as readonly string[]).includes(raw.fit as string) ? raw.fit as MediaFit : "cover";
    if (raw.fit !== undefined && el.fit !== raw.fit) errors.push(`elements[${i}].fit:invalid`);
    el.durationMs = Math.round(clamp(numOr(raw.durationMs, 4000), 500, 60000));
    if (kind === "image" || kind === "animated") { el.soundEnabled = false; el.volume = 0; }
  }
  return el;
}

/** 校验并归一化。未知字段忽略；数值钳制；类型错误记 errors 且 ok=false（导入时整份拒绝）。
 *  schemaVersion 1/缺省迁移元素成单场景；2 单画布 elements 迁移为单场景；
 *  3 以 scenes 为权威（elements 镜像忽略）、兼容字段由第一画面派生回写。 */
export function validateConfig(input: unknown): ValidateResult {
  const errors: string[] = [];
  const cfg = defaultConfig();
  if (!isObj(input)) return { ok: false, config: cfg, errors: ["root:not-object"] };
  const bool = (path: string, v: unknown, set: (b: boolean) => void) => {
    if (v === undefined) return;
    if (typeof v === "boolean") set(v); else errors.push(`${path}:not-boolean`);
  };
  const num = (path: string, v: unknown, lo: number, hi: number, set: (n: number) => void) => {
    if (v === undefined) return;
    if (typeof v === "number" && Number.isFinite(v)) set(clamp(v, lo, hi));
    else errors.push(`${path}:not-number`);
  };
  const str = (path: string, v: unknown, max: number, set: (s: string) => void) => {
    if (v === undefined) return;
    if (typeof v === "string") set(v.slice(0, max)); else errors.push(`${path}:not-string`);
  };

  const schemaIn = input.schemaVersion;
  if (schemaIn !== undefined && schemaIn !== 1 && schemaIn !== 2 && schemaIn !== 3)
    errors.push("schemaVersion:unsupported");
  const isLegacy = schemaIn !== 2 && schemaIn !== 3;
  bool("enabled", input.enabled, (b) => (cfg.enabled = b));
  bool("safeMode", input.safeMode, (b) => (cfg.safeMode = b));
  if (input.language !== undefined) {
    if (input.language === "zh-CN" || input.language === "en") cfg.language = input.language;
    else errors.push("language:invalid");
  }
  bool("faviconSync", input.faviconSync, (b) => (cfg.faviconSync = b));
  // 悬浮入口迁移：v1 的 auto 是旧默认值 → 新默认 never（官方子按钮+快捷键为主入口）；
  // v1 显式 always（常显）保留；只有旧字段 showSettingsEntry 时 true 亦为旧默认值 → never，false → never。
  // v2 显式 auto/always/never 原样保留（设置里开启悬浮入口写 always，关写 never）。
  let entryModeGiven = false;
  if (input.entryMode !== undefined) {
    if (input.entryMode === "auto" || input.entryMode === "always" || input.entryMode === "never") {
      cfg.entryMode = isLegacy && input.entryMode === "auto" ? "never" : input.entryMode;
      entryModeGiven = true;
    } else errors.push("entryMode:invalid");
  }
  if (entryModeGiven) {
    cfg.showSettingsEntry = cfg.entryMode !== "never";
    if (input.showSettingsEntry !== undefined && typeof input.showSettingsEntry !== "boolean")
      errors.push("showSettingsEntry:not-boolean");
  } else if (input.showSettingsEntry !== undefined) {
    if (typeof input.showSettingsEntry === "boolean") {
      cfg.entryMode = !isLegacy && input.showSettingsEntry ? "always" : "never";
      cfg.showSettingsEntry = cfg.entryMode !== "never";
    } else errors.push("showSettingsEntry:not-boolean");
  }

  if (input.timing !== undefined) {
    if (!isObj(input.timing)) errors.push("timing:not-object");
    else {
      num("timing.fallbackMs", input.timing.fallbackMs, 1000, 15000, (n) => (cfg.timing.fallbackMs = Math.round(n)));
      num("timing.hardLimitMs", input.timing.hardLimitMs, 2000, 30000, (n) => (cfg.timing.hardLimitMs = Math.round(n)));
      num("timing.minShowMs", input.timing.minShowMs, 0, 5000, (n) => (cfg.timing.minShowMs = Math.round(n)));
      num("timing.fadeOutMs", input.timing.fadeOutMs, 250, 400, (n) => (cfg.timing.fadeOutMs = Math.round(n)));
    }
  }
  if (cfg.timing.fallbackMs > cfg.timing.hardLimitMs) cfg.timing.fallbackMs = cfg.timing.hardLimitMs;
  if (cfg.timing.minShowMs > cfg.timing.hardLimitMs) cfg.timing.minShowMs = cfg.timing.hardLimitMs;

  if (input.playlist !== undefined) {
    if (!Array.isArray(input.playlist)) errors.push("playlist:not-array");
    else {
      cfg.playlist = [];
      input.playlist.slice(0, 100).forEach((raw, i) => {
        if (!isObj(raw)) { errors.push(`playlist[${i}]:not-object`); return; }
        const kind = raw.kind === "video" || raw.kind === "image" ? raw.kind : null;
        const source = raw.source === "local" || raw.source === "network" ? raw.source : null;
        if (!kind || !source || typeof raw.ref !== "string" || !raw.ref) {
          errors.push(`playlist[${i}]:invalid-item`); return;
        }
        if (source === "network" && !isAllowedNetworkRef(raw.ref)) {
          errors.push(`playlist[${i}]:network-ref-not-allowed`); return;
        }
        cfg.playlist.push({
          id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : `item-${i}`,
          kind, source, ref: raw.ref.slice(0, 2048),
          durationMs: typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)
            ? Math.round(clamp(raw.durationMs, 500, 60000)) : 4000,
          muted: raw.muted !== false,
          animated: raw.animated === true,
        });
      });
    }
  }
  if (input.loop !== undefined) {
    if (input.loop === "list" || input.loop === "single" || input.loop === "once") cfg.loop = input.loop;
    else errors.push("loop:invalid");
  }
  if (input.scenePlayMode !== undefined) {
    if ((SCENE_PLAY_MODES as readonly string[]).includes(input.scenePlayMode as string))
      cfg.scenePlayMode = input.scenePlayMode as ScenePlayMode;
    else errors.push("scenePlayMode:invalid");
  }
  if (input.audio !== undefined) {
    if (!isObj(input.audio)) errors.push("audio:not-object");
    else {
      num("audio.volume", input.audio.volume, 0, 1, (n) => (cfg.audio.volume = n));
      bool("audio.videoSound", input.audio.videoSound, (b) => (cfg.audio.videoSound = b));
      if (isObj(input.audio.bgm)) {
        bool("audio.bgm.enabled", input.audio.bgm.enabled, (b) => (cfg.audio.bgm.enabled = b));
        num("audio.bgm.volume", input.audio.bgm.volume, 0, 1, (n) => (cfg.audio.bgm.volume = n));
        if (typeof input.audio.bgm.ref === "string") cfg.audio.bgm.ref = input.audio.bgm.ref.slice(0, 2048);
        else if (input.audio.bgm.ref !== undefined && input.audio.bgm.ref !== null) errors.push("audio.bgm.ref:not-string");
      } else if (input.audio.bgm !== undefined) errors.push("audio.bgm:not-object");
    }
  }
  if (input.text !== undefined) {
    if (!isObj(input.text)) errors.push("text:not-object");
    else {
      str("text.content", input.text.content, 200, (s) => (cfg.text.content = s));
      if (input.text.position !== undefined) {
        if ((TEXT_POSITIONS as readonly string[]).includes(input.text.position as string))
          cfg.text.position = input.text.position as TextPosition;
        else errors.push("text.position:invalid");
      }
      if (input.text.align !== undefined) {
        if ((TEXT_ALIGNS as readonly string[]).includes(input.text.align as string))
          cfg.text.align = input.text.align as TextAlign;
        else errors.push("text.align:invalid");
      }
      num("text.fontSize", input.text.fontSize, 10, 48, (n) => (cfg.text.fontSize = n));
      num("text.opacity", input.text.opacity, 0, 1, (n) => (cfg.text.opacity = n));
    }
  }
  if (input.display !== undefined) {
    if (!isObj(input.display)) errors.push("display:not-object");
    else {
      if (input.display.fit !== undefined) {
        if ((MEDIA_FITS as readonly string[]).includes(input.display.fit as string))
          cfg.display.fit = input.display.fit as MediaFit;
        else errors.push("display.fit:invalid");
      }
      bool("display.progressLine", input.display.progressLine, (b) => (cfg.display.progressLine = b));
    }
  }
  if (isObj(input.cache)) {
    bool("cache.enabled", input.cache.enabled, (b) => (cfg.cache.enabled = b));
    num("cache.maxBytes", input.cache.maxBytes, 0, 1024 * 1024 * 1024, (n) => (cfg.cache.maxBytes = Math.round(n)));
  } else if (input.cache !== undefined) errors.push("cache:not-object");
  if (isObj(input.readiness)) {
    num("readiness.probeIntervalMs", input.readiness.probeIntervalMs, 100, 5000,
      (n) => (cfg.readiness.probeIntervalMs = Math.round(n)));
    if (Array.isArray(input.readiness.domSelectors)) {
      cfg.readiness.domSelectors = input.readiness.domSelectors
        .filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 200).slice(0, 20);
    } else if (input.readiness.domSelectors !== undefined) errors.push("readiness.domSelectors:not-array");
  } else if (input.readiness !== undefined) errors.push("readiness:not-object");

  // 画面/元素：v3 给了 scenes 以其为权威；v2 elements 迁移单场景；否则旧字段迁移（自动升级）。
  // 上限钳制：场景 ≤10、总元素 ≤100（超出截断不报错，防卡死）；元素 id 全局去重。
  const seenEl = new Set<string>();
  let totalEls = 0;
  const takeElements = (rawList: unknown[], label: string): BootElement[] => {
    const out: BootElement[] = [];
    rawList.forEach((raw, i) => {
      if (totalEls >= MAX_TOTAL_ELEMENTS || out.length >= MAX_ELEMENTS) return;
      const el = validateElement(raw, i, errors);
      if (!el) return;
      if (seenEl.has(el.id)) el.id = `${el.id}-${label}${i}`.slice(0, 80);
      seenEl.add(el.id);
      totalEls += 1;
      out.push(el);
    });
    return out;
  };
  if (input.scenes !== undefined) {
    if (!Array.isArray(input.scenes)) errors.push("scenes:not-array");
    else {
      const seenScene = new Set<string>();
      cfg.scenes = [];
      input.scenes.slice(0, MAX_SCENES).forEach((raw, i) => {
        if (!isObj(raw)) { errors.push(`scenes[${i}]:not-object`); return; }
        let id = typeof raw.id === "string" && raw.id ? raw.id.slice(0, 80) : `scene-${i + 1}`;
        if (seenScene.has(id)) id = `${id}-${i}`.slice(0, 80);
        seenScene.add(id);
        const enterAnim = (ENTER_ANIMS as readonly string[]).includes(raw.enterAnim as string)
          ? raw.enterAnim as EnterAnim : "fade";
        if (raw.enterAnim !== undefined && enterAnim !== raw.enterAnim) errors.push(`scenes[${i}].enterAnim:invalid`);
        const exitAnim = (EXIT_ANIMS as readonly string[]).includes(raw.exitAnim as string)
          ? raw.exitAnim as ExitAnim : "fade";
        if (raw.exitAnim !== undefined && exitAnim !== raw.exitAnim) errors.push(`scenes[${i}].exitAnim:invalid`);
        if (raw.elements !== undefined && !Array.isArray(raw.elements)) errors.push(`scenes[${i}].elements:not-array`);
        cfg.scenes.push({
          id,
          name: typeof raw.name === "string" && raw.name ? raw.name.slice(0, 40) : `画面 ${i + 1}`,
          durationMs: Math.round(clamp(numOr(raw.durationMs, 4000), 500, 60000)),
          enterAnim, exitAnim,
          enterMs: Math.round(clamp(numOr(raw.enterMs, 300), 0, 1000)),
          exitMs: Math.round(clamp(numOr(raw.exitMs, cfg.timing.fadeOutMs), 0, 1000)),
          elements: Array.isArray(raw.elements) ? takeElements(raw.elements, `s${i}-`) : [],
        });
      });
      if (!cfg.scenes.length) cfg.scenes = [makeScene({ elements: [] })];
    }
    cfg.elements = cfg.scenes[0].elements;
    applyLegacyDiffs(cfg, input);
  } else if (input.elements !== undefined) {
    if (!Array.isArray(input.elements)) errors.push("elements:not-array");
    else {
      const els = takeElements(input.elements, "");
      cfg.scenes = [makeScene({ elements: els, exitMs: cfg.timing.fadeOutMs })];
      cfg.elements = els;
    }
    applyLegacyDiffs(cfg, input);
  } else {
    const els = migrateLegacyToElements(cfg);
    cfg.scenes = [makeScene({ elements: els, exitMs: cfg.timing.fadeOutMs })];
    cfg.elements = els;
  }
  cfg.elements = cfg.scenes[0].elements;
  deriveLegacyFromElements(cfg);
  return { ok: errors.length === 0, config: cfg, errors };
}

/** 网络直链仅 https 且拒绝内网/loopback（防 SSRF 式探测）；缓存路由重定向逐跳复用本校验。 */
export function isAllowedNetworkRef(ref: string): boolean {
  try {
    const u = new URL(ref);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false; // 不携带凭据的直链
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (host.includes(":")) {
      // IPv6 字面量：拒 loopback/未指定/链路本地/唯一本地/组播
      if (host === "::1" || host === "::") return false;
      const head = host.split(":")[0];
      const first = parseInt(head || "0", 16);
      if ((first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00 || (first & 0xff00) === 0xff00) return false;
      return true;
    }
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a === 10 || a === 127 || a === 0 || a >= 224 ||
          (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
          (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) ||
          (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0)) return false;
    }
    return true;
  } catch { return false; }
}

/** 音频与门：任一关/音量0/安全模式/单条静音 → 静音。 */
export function isAudible(cfg: BootConfig, item?: PlaylistItem | null, safeMode = false): boolean {
  if (safeMode || cfg.safeMode) return false;
  if (!cfg.audio.videoSound || cfg.audio.volume <= 0) return false;
  if (item && item.muted) return false;
  return true;
}
/** 元素音频与门：安全模式/元素关/元素音量0 → 静音；视频另受原声总开关+总音量约束。 */
export function isElementAudible(cfg: BootConfig, el: BootElement, safeMode = false): boolean {
  if (safeMode || cfg.safeMode) return false;
  if (!el.soundEnabled || el.volume <= 0) return false;
  if (el.kind === "video" && (!cfg.audio.videoSound || cfg.audio.volume <= 0)) return false;
  if (el.kind !== "video" && el.kind !== "audio") return false;
  return true;
}
export function exportConfig(cfg: BootConfig): string {
  return JSON.stringify(validateConfig(cfg).config, null, 2);
}
export function importConfig(json: string): ValidateResult {
  try { return validateConfig(JSON.parse(json)); }
  catch { return { ok: false, config: defaultConfig(), errors: ["json:parse-failed"] }; }
}
