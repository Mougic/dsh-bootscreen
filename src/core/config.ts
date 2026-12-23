// config.ts — 配置 schema、默认值、校验/钳制、导入导出、恢复默认（纯逻辑）
export type LoopMode = "list" | "single" | "once";
export type Language = "zh-CN" | "en";
/** 设置入口档位：auto=官方设置子按钮注入成功则隐藏悬浮按钮、失败自动出现；always=悬浮按钮常显；never=不显示悬浮按钮。 */
export type EntryMode = "auto" | "always" | "never";
export type TextPosition =
  | "top-left" | "top-center" | "top-right"
  | "center"
  | "bottom-left" | "bottom-center" | "bottom-right";
export type TextAlign = "left" | "center" | "right";
export const TEXT_POSITIONS: readonly TextPosition[] = [
  "top-left", "top-center", "top-right", "center", "bottom-left", "bottom-center", "bottom-right",
];
export const TEXT_ALIGNS: readonly TextAlign[] = ["left", "center", "right"];
export interface PlaylistItem {
  id: string;
  kind: "video" | "image";
  source: "local" | "network";
  ref: string;
  durationMs: number;
  muted: boolean;
}
export interface BootConfig {
  schemaVersion: 1;
  enabled: boolean;
  safeMode: boolean;
  language: Language;
  entryMode: EntryMode;
  /** 与 entryMode 同步的兼容字段（旧 client 只认它）：entryMode!=="never" 时为 true。 */
  showSettingsEntry: boolean;
  /** 页内 favicon/标题同步，默认关（不动宿主页面元素，除非用户显式开启）。 */
  faviconSync: boolean;
  timing: { fallbackMs: number; hardLimitMs: number; minShowMs: number; fadeOutMs: number };
  playlist: PlaylistItem[];
  loop: LoopMode;
  audio: { volume: number; videoSound: boolean; bgm: { enabled: boolean; ref: string | null; volume: number } };
  text: { content: string; position: TextPosition; fontSize: number; opacity: number; align: TextAlign };
  cache: { enabled: boolean; maxBytes: number };
  readiness: { domSelectors: string[]; probeIntervalMs: number };
}

export const DEFAULT_CONFIG: BootConfig = {
  schemaVersion: 1,
  enabled: true,
  safeMode: false,
  language: "zh-CN",
  entryMode: "auto",
  showSettingsEntry: true,
  faviconSync: false,
  timing: { fallbackMs: 4000, hardLimitMs: 8000, minShowMs: 600, fadeOutMs: 320 },
  playlist: [],
  loop: "list",
  audio: { volume: 0, videoSound: false, bgm: { enabled: false, ref: null, volume: 0 } },
  text: { content: "正在启动 DSH…", position: "bottom-center", fontSize: 15, opacity: 0.85, align: "center" },
  cache: { enabled: true, maxBytes: 200 * 1024 * 1024 },
  readiness: { domSelectors: [], probeIntervalMs: 250 },
};

export function defaultConfig(): BootConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as BootConfig;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export interface ValidateResult { ok: boolean; config: BootConfig; errors: string[] }

/** 校验并归一化。未知字段忽略；数值钳制；类型错误记 errors 且 ok=false（导入时整份拒绝）。 */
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

  if (input.schemaVersion !== undefined && input.schemaVersion !== 1) errors.push("schemaVersion:unsupported");
  bool("enabled", input.enabled, (b) => (cfg.enabled = b));
  bool("safeMode", input.safeMode, (b) => (cfg.safeMode = b));
  if (input.language !== undefined) {
    if (input.language === "zh-CN" || input.language === "en") cfg.language = input.language;
    else errors.push("language:invalid");
  }
  bool("faviconSync", input.faviconSync, (b) => (cfg.faviconSync = b));
  // entryMode 与 showSettingsEntry 同步兼容：
  // - 只给 entryMode：showSettingsEntry 由它派生（never→false，其余→true）；
  // - 只给旧字段 showSettingsEntry：entryMode 派生为 always/never；
  // - 两者都给：entryMode 为准并回写 showSettingsEntry；都不给：auto/true。
  let entryModeGiven = false;
  if (input.entryMode !== undefined) {
    if (input.entryMode === "auto" || input.entryMode === "always" || input.entryMode === "never") {
      cfg.entryMode = input.entryMode;
      entryModeGiven = true;
    } else errors.push("entryMode:invalid");
  }
  if (entryModeGiven) {
    cfg.showSettingsEntry = cfg.entryMode !== "never";
    if (input.showSettingsEntry !== undefined && typeof input.showSettingsEntry !== "boolean")
      errors.push("showSettingsEntry:not-boolean");
  } else if (input.showSettingsEntry !== undefined) {
    if (typeof input.showSettingsEntry === "boolean") {
      cfg.showSettingsEntry = input.showSettingsEntry;
      cfg.entryMode = input.showSettingsEntry ? "always" : "never";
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
  // 硬上限永远优先：fallback 不得超过 hardLimit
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
          muted: raw.muted !== false, // 默认静音：只有显式 false 才可能出声（仍受音频与门约束）
        });
      });
    }
  }
  if (input.loop !== undefined) {
    if (input.loop === "list" || input.loop === "single" || input.loop === "once") cfg.loop = input.loop;
    else errors.push("loop:invalid");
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
export function exportConfig(cfg: BootConfig): string {
  return JSON.stringify(validateConfig(cfg).config, null, 2);
}
export function importConfig(json: string): ValidateResult {
  try { return validateConfig(JSON.parse(json)); }
  catch { return { ok: false, config: defaultConfig(), errors: ["json:parse-failed"] }; }
}
