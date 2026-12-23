// config.ts — 配置 schema、默认值、校验/钳制、导入导出、恢复默认（纯逻辑）
export type LoopMode = "list" | "single" | "once";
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
  showSettingsEntry: boolean;
  timing: { fallbackMs: number; hardLimitMs: number; minShowMs: number; fadeOutMs: number };
  playlist: PlaylistItem[];
  loop: LoopMode;
  audio: { volume: number; videoSound: boolean; bgm: { enabled: boolean; ref: string | null; volume: number } };
  text: { content: string; position: string; fontSize: number; opacity: number; align: string };
  cache: { enabled: boolean; maxBytes: number };
  readiness: { domSelectors: string[]; probeIntervalMs: number };
}

export const DEFAULT_CONFIG: BootConfig = {
  schemaVersion: 1,
  enabled: true,
  safeMode: false,
  showSettingsEntry: true,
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
  bool("showSettingsEntry", input.showSettingsEntry, (b) => (cfg.showSettingsEntry = b));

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
      str("text.position", input.text.position, 32, (s) => (cfg.text.position = s));
      str("text.align", input.text.align, 16, (s) => (cfg.text.align = s));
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

/** 网络直链仅 https 且拒绝内网/loopback（防 SSRF 式探测）；P0 仅校验，播放留 P1。 */
export function isAllowedNetworkRef(ref: string): boolean {
  try {
    const u = new URL(ref);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host === "::1") return false;
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) || (a === 169 && b === 254)) return false;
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
