// settings.ts — 完整设置页（苹果风分组：通用/播放/素材/图标/数据与诊断/关于）
// 自定义 Toggle / 自定义下拉（禁原生 select/checkbox）、设置搜索过滤行、Esc/点遮罩关闭、
// 深色跟随 prefers-color-scheme、中英双语按 cfg.language。预览时收起 sheet、结束恢复。
import {
  defaultConfig, exportConfig, isAllowedNetworkRef,
  type BootConfig, type PlaylistItem,
} from "../core/config.ts";
import { buildIco, buildIcns, buildWindowsIconScript, buildWindowsIconRestoreScript } from "../core/icon-pack.ts";
import { canopyIconSvg, canopySvgSource } from "./icon.ts";
import { normalizeLang, searchText, t, type I18nKey, type Lang } from "./i18n.ts";

export interface SettingsApi {
  save(cfg: BootConfig): Promise<boolean>;
  reset(): Promise<BootConfig | null>;
  importJson(json: string): Promise<BootConfig | null>;
  /** 上传素材；audio 返回 kind:"audio"（设为背景音乐，不进播放列表）。 */
  upload(file: File): Promise<{ id: string; kind: "video" | "image" | "audio" } | null>;
  /** 预览播放层；Promise 在预览结束（点击/Esc/超时）后 resolve，设置页据此恢复 sheet。 */
  preview(cfg: BootConfig): Promise<void>;
  /** 删除 host 上的本地素材文件（DELETE /bootscreen/asset?id=）。 */
  deleteAsset(id: string): Promise<boolean>;
  /** GET /bootscreen/diagnostics 原始 JSON（形状由 host 定，展示端防御式读取）；失败 null。 */
  diagnostics(): Promise<unknown | null>;
  /** POST /bootscreen/cache {action:"clear"}。 */
  clearCache(): Promise<unknown>;
  /** POST /bootscreen/asset {action:"cleanup",keepIds} 清孤儿文件。 */
  cleanupOrphans(keepIds: string[]): Promise<unknown>;
  /** POST /bootscreen/asset {action:"list"} 素材清单。 */
  listAssets(): Promise<unknown>;
  /** 官方设置子按钮注入状态："injected" | "not-found"。 */
  entryStatus(): string;
  /** 入口探测结果（脱敏：标签/role/文本长度/象限/分数）。 */
  entryProbe(): unknown;
}

/* ---------- 纯函数（便于单测） ---------- */

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 简单 store-zip（无压缩）打包，图标包下载用；不依赖第三方库。 */
export function buildStoreZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 文件名
    local.setUint16(8, 0, true); // store
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + f.data.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of all) { out.set(c, pos); pos += c.length; }
  return out;
}

const SAFE_DETAIL_KEYS = new Set(["reason", "state", "code", "shownMs", "count", "kind", "source", "mode", "len"]);

/** 脱敏诊断：只留状态类字段与日志事件，剥路径/URL 全文/文字内容/素材 ref。 */
export function sanitizeDiagnostics(diag: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const src = (typeof diag === "object" && diag !== null ? diag : {}) as Record<string, any>;
  const pick = (...keys: string[]) => {
    for (const k of keys) if (src[k] !== undefined) return src[k];
    return undefined;
  };
  const rawLogs: any[] = Array.isArray(src.logTail) ? src.logTail : Array.isArray(src.logs) ? src.logs : [];
  const logTail = rawLogs.slice(-30).map((e: any) => {
    if (typeof e !== "object" || e === null) return { event: String(e).replace(/[^\w\-.:]/g, "").slice(0, 64) };
    const detail: Record<string, unknown> = {};
    if (typeof e.detail === "object" && e.detail !== null) {
      for (const [k, v] of Object.entries(e.detail)) {
        if (SAFE_DETAIL_KEYS.has(k) && (typeof v === "number" || typeof v === "boolean")) detail[k] = v;
        else if (SAFE_DETAIL_KEYS.has(k) && typeof v === "string") detail[k] = v.replace(/[^\w\-.:]/g, "").slice(0, 64);
      }
    }
    return {
      ts: typeof e.ts === "string" ? e.ts.slice(0, 32) : undefined,
      event: String(e.event ?? "unknown").replace(/[^\w\-.:]/g, "").slice(0, 64),
      ...(Object.keys(detail).length ? { detail } : {}),
    };
  });
  const cacheBytes = pick("cacheBytes", "cacheUsageBytes", "cacheSize") ??
    src.cache?.bytes ?? src.cache?.usageBytes ?? src.cache?.usage ?? src.cache?.size ?? src.cache?.totalBytes;
  return {
    app: "dsh-bootscreen",
    version: typeof src.version === "string" ? src.version.slice(0, 32) : undefined,
    lastOutcome: pick("lastOutcome", "lastReason", "outcome"),
    shownMs: pick("shownMs", "lastShownMs"),
    safetyMode: pick("safetyMode", "mode"),
    configInvalid: pick("invalid", "configInvalid"),
    cacheBytes: typeof cacheBytes === "number" ? cacheBytes : undefined,
    logTail,
    ...extra,
  };
}

/** 从诊断 JSON 里防御式取缓存占用字节数；取不到返回 null。 */
export function cacheBytesOf(diag: unknown): number | null {
  const clean = sanitizeDiagnostics(diag);
  return typeof clean.cacheBytes === "number" ? clean.cacheBytes : null;
}

/* ---------- 设置页 ---------- */

const CSS = `
:host{all:initial;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;
  --bg:#f5f5f7;--card:#fff;--text:#1d1d1f;--muted:#6e6e73;--line:#e8e8ed;--blue:#0071e3;--green:#34c759;
  --red:#d70015;--fill:#e8e8ed;--input:#fff;--border:#d2d2d7}
@media (prefers-color-scheme:dark){:host{--bg:#1c1c1e;--card:#2c2c2e;--text:#f5f5f7;--muted:#98989f;
  --line:#3a3a3c;--fill:#3a3a3c;--input:#1c1c1e;--border:#48484a}}
*{box-sizing:border-box}
.scrim{position:absolute;inset:0;background:rgba(0,0,0,.35)}
.sheet{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,94vw);max-height:90vh;
  overflow:auto;background:var(--bg);border-radius:20px;padding:20px 20px 14px;box-shadow:0 24px 60px rgba(0,0,0,.3);color:var(--text)}
.head{display:flex;align-items:center;gap:10px}
.head .mark{display:inline-flex}
h2{font-size:20px;margin:0;font-weight:600}
.sub{color:var(--muted);font-size:12px;margin:4px 0 12px}
.banner{background:rgba(255,149,0,.14);border:1px solid rgba(255,149,0,.45);border-radius:12px;
  padding:10px 12px;font-size:13px;margin-bottom:12px;display:flex;gap:10px;align-items:center;justify-content:space-between}
.search{width:100%;border:0;border-radius:10px;padding:9px 12px;font-size:14px;background:var(--fill);color:var(--text);margin-bottom:14px}
.search:focus{outline:2px solid var(--blue);outline-offset:-2px}
.gtitle{font-size:12px;color:var(--muted);margin:14px 4px 6px;font-weight:600}
.card{background:var(--card);border-radius:14px;padding:2px 14px}
.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 0;
  border-bottom:1px solid var(--line);font-size:14px;min-height:44px}
.row:last-child{border-bottom:0}
.row .lab{flex:1;min-width:0}
.row .hint{display:block;color:var(--muted);font-size:12px;margin-top:2px}
.toggle{flex:none;width:51px;height:31px;border-radius:16px;border:0;background:var(--fill);position:relative;cursor:pointer;padding:0;transition:background .2s}
.toggle::after{content:"";position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;
  background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.25);transition:transform .22s cubic-bezier(.3,1.4,.5,1)}
.toggle[aria-checked="true"]{background:var(--green)}
.toggle[aria-checked="true"]::after{transform:translateX(20px)}
.toggle:focus-visible,button:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.dd{position:relative;flex:none}
.dd-btn{border:1px solid var(--border);border-radius:9px;padding:7px 26px 7px 10px;font-size:14px;
  background:var(--input);color:var(--text);cursor:pointer;max-width:250px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;position:relative}
.dd-btn::after{content:"⌄";position:absolute;right:8px;top:50%;transform:translateY(-55%);color:var(--muted)}
.dd-pop{position:absolute;right:0;top:calc(100% + 6px);z-index:30;min-width:200px;background:var(--card);
  border:1px solid var(--border);border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.22);padding:5px}
.dd-opt{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:0;background:none;color:var(--text);
  font-size:14px;padding:9px 10px;border-radius:9px;cursor:pointer;min-height:40px}
.dd-opt:hover,.dd-opt.active{background:var(--fill)}
.dd-opt .check{width:16px;color:var(--blue);font-weight:700}
input[type=number],input[type=text],input[type=url]{border:1px solid var(--border);border-radius:9px;padding:7px 9px;
  font-size:14px;background:var(--input);color:var(--text)}
input[type=number]{width:110px}input[type=text]{width:210px}input[type=url]{flex:1;min-width:0}
input:focus{outline:2px solid var(--blue);outline-offset:-1px}
.slider{display:flex;align-items:center;gap:8px;flex:none}
.slider input[type=range]{width:130px;accent-color:var(--blue)}
.slider .val{font-size:13px;color:var(--muted);min-width:38px;text-align:right}
button.btn{border:0;border-radius:10px;padding:8px 14px;font-size:14px;background:var(--fill);color:var(--text);cursor:pointer;min-height:36px}
button.btn.primary{background:var(--blue);color:#fff}
button.btn.danger{color:var(--red)}
button.btn.small{padding:5px 9px;font-size:13px;min-height:30px}
button.btn:disabled{opacity:.4;cursor:default}
.bar{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;position:sticky;bottom:0;background:var(--bg);padding:10px 0 4px}
.msg{font-size:12px;color:var(--muted);min-height:16px;margin-top:6px}
.item{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px}
.item:last-child{border-bottom:0}
.thumb{width:56px;height:36px;border-radius:8px;object-fit:cover;background:var(--fill);flex:none}
.item .meta{flex:1;min-width:0}
.item .name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item .kind{color:var(--muted);font-size:12px}
.item input[type=number]{width:64px;padding:5px 7px}
.item .sound{display:flex;align-items:center;gap:6px;color:var(--muted)}
.item .sound .toggle{width:41px;height:25px}
.item .sound .toggle::after{width:21px;height:21px}
.item .sound .toggle[aria-checked="true"]::after{transform:translateX(16px)}
.iconprev{display:flex;align-items:flex-end;gap:18px;padding:6px 0}
.iconprev figure{margin:0;text-align:center;color:var(--muted);font-size:11px}
pre.log{background:var(--input);border:1px solid var(--line);border-radius:10px;padding:10px;font-size:11px;
  max-height:150px;overflow:auto;white-space:pre-wrap;word-break:break-all;margin:6px 0}
.empty{color:var(--muted);font-size:13px;padding:10px 0}
.noresult{display:none;color:var(--muted);font-size:13px;text-align:center;padding:18px 0}
`;

export function openSettings(
  cfgIn: BootConfig,
  api: SettingsApi,
  opts: { invalid?: boolean } = {},
): () => void {
  let cfg: BootConfig = JSON.parse(JSON.stringify(cfgIn));
  let invalid = !!opts.invalid;
  let diag: unknown = null;
  let closed = false;
  const lang = (): Lang => normalizeLang(cfg.language);
  const L = (k: I18nKey) => t(lang(), k);

  const host = document.createElement("div");
  host.setAttribute("data-dsh-bootscreen", "settings");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483001;";
  const root = host.attachShadow({ mode: "open" });
  document.body.appendChild(host);

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };

  /* 控件注册表：同 bindKey 的 Toggle 互相同步（如 favicon 两处开关） */
  const toggleRegistry: Array<{ key: string; refresh: () => void }> = [];
  let closeDropdown: (() => void) | null = null;

  const makeToggle = (bindKey: string, get: () => boolean, set: (v: boolean) => void, label: string) => {
    const btn = el("button", "toggle");
    btn.type = "button";
    btn.setAttribute("role", "switch");
    btn.setAttribute("aria-label", label);
    const refresh = () => btn.setAttribute("aria-checked", String(!!get()));
    refresh();
    toggleRegistry.push({ key: bindKey, refresh });
    btn.addEventListener("click", () => {
      set(!get());
      toggleRegistry.filter((r) => r.key === bindKey).forEach((r) => r.refresh());
    });
    return btn;
  };

  const makeDropdown = (
    options: Array<{ value: string; label: string }>,
    get: () => string,
    set: (v: string) => void,
    label: string,
  ) => {
    const wrap = el("div", "dd");
    const btn = el("button", "dd-btn");
    btn.type = "button";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-label", label);
    const labelOf = () => options.find((o) => o.value === get())?.label ?? get();
    btn.textContent = labelOf();
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (closeDropdown) { const c = closeDropdown; closeDropdown = null; c(); return; }
      const pop = el("div", "dd-pop");
      pop.setAttribute("role", "listbox");
      const close = () => { pop.remove(); if (closeDropdown === close) closeDropdown = null; };
      closeDropdown = close;
      options.forEach((o) => {
        const opt = el("button", "dd-opt" + (o.value === get() ? " active" : ""));
        opt.type = "button";
        opt.setAttribute("role", "option");
        opt.setAttribute("aria-selected", String(o.value === get()));
        const check = el("span", "check", o.value === get() ? "✓" : "");
        const text = el("span", "", o.label);
        opt.append(check, text);
        opt.addEventListener("click", (ev) => {
          ev.stopPropagation();
          set(o.value);
          btn.textContent = labelOf();
          close();
        });
        pop.appendChild(opt);
      });
      wrap.appendChild(pop);
      (pop.querySelector(".dd-opt.active") as HTMLElement | null)?.focus();
    });
    wrap.appendChild(btn);
    return wrap;
  };

  const makeNumber = (get: () => number, set: (v: number) => void, min: number, max: number, step = 100) => {
    const input = el("input");
    input.type = "number";
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.value = String(get());
    input.addEventListener("change", () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) set(Math.min(max, Math.max(min, v)));
      input.value = String(get());
    });
    return input;
  };

  const makeSlider = (get: () => number, set: (v: number) => void, min: number, max: number, step: number, fmt: (v: number) => string) => {
    const wrap = el("div", "slider");
    const input = el("input");
    input.type = "range";
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.value = String(get());
    const val = el("span", "val", fmt(get()));
    input.addEventListener("input", () => { set(Number(input.value)); val.textContent = fmt(get()); });
    wrap.append(input, val);
    return wrap;
  };

  const makeButton = (text: string, cls: string, onClick: () => void) => {
    const b = el("button", `btn ${cls}`, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  /* 行/分组构建：data-search 供搜索过滤（中英双语关键词） */
  const row = (labelKey: I18nKey, control: Node, hintKey?: I18nKey) => {
    const r = el("div", "row");
    r.dataset.search = searchText(lang(), labelKey) + (hintKey ? " " + searchText(lang(), hintKey) : "");
    const lab = el("span", "lab", L(labelKey));
    if (hintKey) lab.appendChild(el("span", "hint", L(hintKey)));
    r.append(lab, control);
    return r;
  };
  const group = (titleKey: I18nKey, rows: Node[]) => {
    const wrap = el("section");
    wrap.dataset.group = "1";
    wrap.appendChild(el("div", "gtitle", L(titleKey)));
    const card = el("div", "card");
    rows.forEach((r) => card.appendChild(r));
    wrap.appendChild(card);
    return wrap;
  };

  let msgEl: HTMLElement | null = null;
  const msg = (text: string) => { if (msgEl) msgEl.textContent = text; };
  const collect = (): BootConfig => {
    cfg.showSettingsEntry = cfg.entryMode !== "never"; // 旧字段与 entryMode 同步
    return JSON.parse(JSON.stringify(cfg));
  };
  const close = () => {
    if (closed) return;
    closed = true;
    try { document.removeEventListener("keydown", onKey, true); } catch { /* ignore */ }
    try { host.remove(); } catch { /* ignore */ }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || closed) return;
    if (closeDropdown) { const c = closeDropdown; closeDropdown = null; c(); e.stopPropagation(); return; }
    // 只在设置页可见时关 sheet（预览收起期间 Esc 归预览层）
    if (host.style.display !== "none") { e.stopPropagation(); close(); }
  };
  document.addEventListener("keydown", onKey, true);
  host.addEventListener("click", () => { if (closeDropdown) { const c = closeDropdown; closeDropdown = null; c(); } });

  const download = (data: string | Uint8Array, filename: string, type: string) => {
    const blob = new Blob([data as BlobPart], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      msg(L("copied"));
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        msg(L("copied"));
      } catch { msg(L("copyFailed")); }
    }
  };

  /* ---------- 各分组 ---------- */
  const generalGroup = () => group("groupGeneral", [
    row("enabled", makeToggle("enabled", () => cfg.enabled, (v) => (cfg.enabled = v), L("enabled"))),
    row("safeMode", makeToggle("safeMode", () => cfg.safeMode, (v) => (cfg.safeMode = v), L("safeMode")), "safeModeHint"),
    row("language", makeDropdown(
      [{ value: "zh-CN", label: "简体中文" }, { value: "en", label: "English" }],
      () => cfg.language,
      (v) => { cfg.language = v as Lang; render(); },
      L("language"),
    )),
    row("entryMode", makeDropdown(
      [
        { value: "auto", label: L("entryAuto") },
        { value: "always", label: L("entryAlways") },
        { value: "never", label: L("entryNever") },
      ],
      () => cfg.entryMode,
      (v) => (cfg.entryMode = v as BootConfig["entryMode"]),
      L("entryMode"),
    )),
    row("faviconSync", makeToggle("faviconSync", () => cfg.faviconSync, (v) => (cfg.faviconSync = v), L("faviconSync")), "faviconSyncHint"),
  ]);

  const playbackGroup = () => {
    const bgmFile = el("input");
    bgmFile.type = "file";
    bgmFile.accept = "audio/*";
    bgmFile.hidden = true;
    bgmFile.addEventListener("change", async () => {
      const f = bgmFile.files?.[0];
      if (!f) return;
      const saved = await api.upload(f);
      if (!saved || saved.kind !== "audio") { msg(L("uploadFailed")); return; }
      cfg.audio.bgm.ref = saved.id;
      render();
      msg(L("bgmUploaded"));
    });
    const bgmCtl = el("span");
    bgmCtl.style.cssText = "display:flex;gap:8px;align-items:center";
    const bgmState = el("span", "", cfg.audio.bgm.ref ? L("bgmSet") : L("bgmNone"));
    bgmState.style.cssText = "color:var(--muted);font-size:12px";
    bgmCtl.append(
      bgmState,
      makeButton(L("bgmUpload"), "small", () => bgmFile.click()),
      ...(cfg.audio.bgm.ref ? [makeButton(L("bgmClear"), "small danger", () => { cfg.audio.bgm.ref = null; cfg.audio.bgm.enabled = false; render(); })] : []),
      bgmFile,
    );
    const textInput = el("input");
    textInput.type = "text";
    textInput.maxLength = 200;
    textInput.value = cfg.text.content;
    textInput.addEventListener("input", () => (cfg.text.content = textInput.value));
    return group("groupPlayback", [
      row("fallbackMs", makeNumber(() => cfg.timing.fallbackMs, (v) => (cfg.timing.fallbackMs = Math.round(v)), 1000, 15000, 500)),
      row("hardLimitMs", makeNumber(() => cfg.timing.hardLimitMs, (v) => (cfg.timing.hardLimitMs = Math.round(v)), 2000, 30000, 500)),
      row("minShowMs", makeNumber(() => cfg.timing.minShowMs, (v) => (cfg.timing.minShowMs = Math.round(v)), 0, 5000, 100)),
      row("fadeOutMs", makeNumber(() => cfg.timing.fadeOutMs, (v) => (cfg.timing.fadeOutMs = Math.round(v)), 250, 400, 10)),
      row("loop", makeDropdown(
        [
          { value: "list", label: L("loopList") },
          { value: "single", label: L("loopSingle") },
          { value: "once", label: L("loopOnce") },
        ],
        () => cfg.loop,
        (v) => (cfg.loop = v as BootConfig["loop"]),
        L("loop"),
      )),
      row("textContent", textInput),
      row("textPosition", makeDropdown(
        [
          { value: "bottom-center", label: L("posBottomCenter") },
          { value: "top-center", label: L("posTopCenter") },
          { value: "center", label: L("posCenter") },
          { value: "bottom-left", label: L("posBottomLeft") },
        ],
        () => cfg.text.position,
        (v) => (cfg.text.position = v as BootConfig["text"]["position"]),
        L("textPosition"),
      )),
      row("textFontSize", makeSlider(() => cfg.text.fontSize, (v) => (cfg.text.fontSize = v), 10, 48, 1, (v) => `${Math.round(v)}px`)),
      row("textOpacity", makeSlider(() => cfg.text.opacity, (v) => (cfg.text.opacity = v), 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`)),
      row("textAlign", makeDropdown(
        [
          { value: "left", label: L("alignLeft") },
          { value: "center", label: L("alignCenter") },
          { value: "right", label: L("alignRight") },
        ],
        () => cfg.text.align,
        (v) => (cfg.text.align = v as BootConfig["text"]["align"]),
        L("textAlign"),
      )),
      row("videoSound", makeToggle("videoSound", () => cfg.audio.videoSound, (v) => (cfg.audio.videoSound = v), L("videoSound")), "audioGateHint"),
      row("volume", makeSlider(() => cfg.audio.volume, (v) => (cfg.audio.volume = v), 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`)),
      row("bgmEnabled", makeToggle("bgmEnabled", () => cfg.audio.bgm.enabled, (v) => (cfg.audio.bgm.enabled = v), L("bgmEnabled"))),
      row("bgmVolume", makeSlider(() => cfg.audio.bgm.volume, (v) => (cfg.audio.bgm.volume = v), 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`)),
      row("bgmUpload", bgmCtl),
    ]);
  };

  const thumbUrl = (item: PlaylistItem) => item.source === "network"
    ? `/bootscreen/cache?url=${encodeURIComponent(item.ref)}`
    : `/bootscreen/asset?id=${encodeURIComponent(item.ref)}`;

  const assetsGroup = () => {
    const file = el("input");
    file.type = "file";
    file.accept = "image/*,video/*,audio/*";
    file.hidden = true;
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (!f) return;
      const saved = await api.upload(f);
      if (!saved) { msg(L("uploadFailed")); return; }
      if (saved.kind === "audio") {
        cfg.audio.bgm.ref = saved.id;
        render();
        msg(L("bgmUploaded"));
        return;
      }
      cfg.playlist.push({ id: saved.id, kind: saved.kind, source: "local", ref: saved.id, durationMs: 4000, muted: true });
      render();
      msg(L("uploaded"));
    });

    const urlInput = el("input");
    urlInput.type = "url";
    urlInput.placeholder = "https://…";
    let networkKind: "image" | "video" = "image";
    const netCtl = el("span");
    netCtl.style.cssText = "display:flex;gap:8px;align-items:center;flex:1";
    netCtl.append(
      urlInput,
      makeDropdown(
        [{ value: "image", label: L("kindImage") }, { value: "video", label: L("kindVideo") }],
        () => networkKind,
        (v) => (networkKind = v as "image" | "video"),
        L("networkKind"),
      ),
      makeButton(L("addNetwork"), "small", () => {
        const ref = urlInput.value.trim();
        if (!isAllowedNetworkRef(ref)) { msg(L("networkInvalid")); return; }
        cfg.playlist.push({
          id: `net-${Date.now().toString(36)}`, kind: networkKind, source: "network",
          ref, durationMs: 4000, muted: true,
        });
        render();
        msg(L("networkAdded"));
      }),
    );

    const listBox = el("div");
    if (!cfg.playlist.length) listBox.appendChild(el("div", "empty", L("emptyPlaylist")));
    cfg.playlist.forEach((item, i) => {
      const div = el("div", "item");
      div.dataset.search = `${item.kind} ${item.source} ${searchText(lang(), "itemSound")} ${searchText(lang(), "itemDuration")}`;
      let thumb: HTMLElement;
      if (item.kind === "video") {
        const v = el("video", "thumb");
        v.src = thumbUrl(item);
        v.muted = true;
        v.playsInline = true;
        v.preload = "metadata"; // poster 帧：浏览器取首帧
        thumb = v;
      } else {
        const img = el("img", "thumb");
        img.src = thumbUrl(item);
        img.alt = "";
        img.loading = "lazy";
        thumb = img;
      }
      const meta = el("div", "meta");
      let displayRef = item.ref;
      if (item.source === "network") {
        try { displayRef = new URL(item.ref).hostname; } catch { displayRef = "https://…"; }
      }
      meta.append(
        el("div", "name", displayRef),
        el("div", "kind", `${item.kind === "video" ? L("kindVideo") : L("kindImage")} · ${item.source === "network" ? L("network") : L("local")}`),
      );
      const dur = el("input");
      dur.type = "number";
      dur.min = "0.5"; dur.max = "60"; dur.step = "0.5";
      dur.value = String(item.durationMs / 1000);
      dur.title = L("itemDuration");
      dur.setAttribute("aria-label", L("itemDuration"));
      dur.addEventListener("change", () => {
        const s = Number(dur.value);
        if (Number.isFinite(s)) item.durationMs = Math.round(Math.min(60, Math.max(0.5, s)) * 1000);
        dur.value = String(item.durationMs / 1000);
      });
      const soundWrap = el("span", "sound");
      if (item.kind === "video") {
        soundWrap.append(
          el("span", "", L("itemSound")),
          makeToggle(`sound-${item.id}`, () => !item.muted, (v) => (item.muted = !v), L("itemSound")),
        );
      }
      const up = makeButton("↑", "small", () => {
        if (i === 0) return;
        [cfg.playlist[i - 1], cfg.playlist[i]] = [cfg.playlist[i], cfg.playlist[i - 1]];
        render();
      });
      up.title = L("moveUp"); up.disabled = i === 0;
      const down = makeButton("↓", "small", () => {
        if (i >= cfg.playlist.length - 1) return;
        [cfg.playlist[i + 1], cfg.playlist[i]] = [cfg.playlist[i], cfg.playlist[i + 1]];
        render();
      });
      down.title = L("moveDown"); down.disabled = i >= cfg.playlist.length - 1;
      let confirming = false;
      const del = makeButton(L("deleteItem"), "small danger", async () => {
        if (!confirming) {
          confirming = true;
          del.textContent = L("confirmDelete");
          setTimeout(() => { confirming = false; del.textContent = L("deleteItem"); }, 3000);
          return;
        }
        let ok = true;
        if (item.source === "local") ok = await api.deleteAsset(item.ref); // 同步删 host 文件，不留孤儿
        cfg.playlist.splice(i, 1);
        render();
        msg(ok ? L("deleted") : L("deleteFailed"));
      });
      div.append(thumb, meta, dur, soundWrap, up, down, del);
      listBox.appendChild(div);
    });

    const cacheCtl = el("span");
    cacheCtl.style.cssText = "display:flex;gap:8px;align-items:center";
    const usage = el("span", "", "");
    usage.id = "cacheUsage";
    usage.style.cssText = "color:var(--muted);font-size:13px";
    cacheCtl.append(
      usage,
      makeButton(L("clearCache"), "small", async () => {
        const r = await api.clearCache();
        msg(r ? L("cacheCleared") : L("cacheClearFailed"));
        void refreshDiag();
      }),
      makeButton(L("cleanupOrphans"), "small", async () => {
        const keepIds = cfg.playlist.filter((p) => p.source === "local").map((p) => p.ref);
        if (cfg.audio.bgm.ref && !/^https:\/\//i.test(cfg.audio.bgm.ref)) keepIds.push(cfg.audio.bgm.ref);
        const r: any = await api.cleanupOrphans(keepIds);
        if (r) {
          const n = typeof r.removed === "number" ? r.removed : typeof r.count === "number" ? r.count : null;
          msg(n === null ? L("orphansCleaned") : `${L("orphansCleaned")}（${n}）`);
        } else msg(L("orphansFailed"));
      }),
    );

    const wrap = group("groupAssets", [
      row("uploadAsset", (() => {
        const c = el("span");
        c.append(makeButton(L("uploadAsset"), "", () => file.click()), file);
        return c;
      })(), "uploadHint"),
      row("networkUrl", netCtl),
      row("cacheUsage", cacheCtl),
    ]);
    const card = wrap.querySelector(".card") as HTMLElement;
    const listRow = el("div");
    listRow.dataset.search = searchText(lang(), "groupAssets") + " " +
      searchText(lang(), "itemSound") + " " + searchText(lang(), "itemDuration") + " video image local network";
    listRow.appendChild(listBox);
    card.appendChild(listRow);
    return wrap;
  };

  const toBytes = (v: unknown): Uint8Array => {
    if (typeof v === "string") return new TextEncoder().encode(v);
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    return new TextEncoder().encode(String(v ?? ""));
  };

  const pngAtSize = (size: number): Promise<Uint8Array> => new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([canopySvgSource(512)], { type: "image/svg+xml" }));
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size; canvas.height = size;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) throw new Error("no-2d-context");
        ctx2d.drawImage(img, 0, 0, size, size);
        canvas.toBlob(async (blob) => {
          URL.revokeObjectURL(url);
          if (!blob) { reject(new Error("toBlob-failed")); return; }
          resolve(new Uint8Array(await blob.arrayBuffer()));
        }, "image/png");
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("svg-load-failed")); };
    img.src = url;
  });

  const downloadIconPack = async () => {
    try {
      const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
      const pngs = await Promise.all(sizes.map(async (size) => ({ size, bytes: await pngAtSize(size) })));
      const ico = toBytes(buildIco(pngs.filter((p) => p.size <= 256)));
      const icns = toBytes(buildIcns(pngs));
      const zip = buildStoreZip([
        { name: "icon.ico", data: ico },
        { name: "icon.icns", data: icns },
        { name: "icon.svg", data: new TextEncoder().encode(canopySvgSource(512)) },
        ...pngs.map((p) => ({ name: `png/icon-${p.size}.png`, data: p.bytes })),
        { name: "windows-set-icon.ps1", data: toBytes(buildWindowsIconScript()) },
        { name: "windows-restore-icon.ps1", data: toBytes(buildWindowsIconRestoreScript()) },
      ]);
      download(zip, "dsh-bootscreen-icons.zip", "application/zip");
      msg(L("packDone"));
    } catch {
      msg(L("packFailed"));
    }
  };

  const iconGroup = () => {
    const prev = el("div", "iconprev");
    [16, 32, 64].forEach((size) => {
      const fig = el("figure");
      const holder = el("div");
      holder.innerHTML = canopyIconSvg(size, "color");
      fig.append(holder, el("figcaption", "", `${size}px`));
      prev.appendChild(fig);
    });
    const mono = el("figure");
    const monoHolder = el("div");
    monoHolder.innerHTML = canopyIconSvg(32, "mono");
    mono.append(monoHolder, el("figcaption", "", "mono"));
    prev.appendChild(mono);
    return group("groupIcon", [
      row("iconPreview", prev),
      row("downloadPack", makeButton(L("downloadPack"), "", () => void downloadIconPack())),
      row("downloadScript", makeButton(L("downloadScript"), "", () =>
        download(toBytes(buildWindowsIconScript()), "dsh-bootscreen-set-icon.ps1", "text/plain")), "scriptRisk"),
      row("downloadRestore", makeButton(L("downloadRestore"), "", () =>
        download(toBytes(buildWindowsIconRestoreScript()), "dsh-bootscreen-restore-icon.ps1", "text/plain"))),
      row("faviconSync", makeToggle("faviconSync", () => cfg.faviconSync, (v) => (cfg.faviconSync = v), L("faviconSync")), "faviconSyncHint"),
    ]);
  };

  const dataGroup = () => {
    const importFile = el("input");
    importFile.type = "file";
    importFile.accept = "application/json";
    importFile.hidden = true;
    importFile.addEventListener("change", async () => {
      const f = importFile.files?.[0];
      if (!f) return;
      const imported = await api.importJson(await f.text());
      if (imported) { cfg = imported; invalid = false; render(); msg(L("importOk")); }
      else msg(L("importFailed"));
    });
    let confirmingReset = false;
    const resetBtn = makeButton(L("restoreDefault"), "danger", async () => {
      if (!confirmingReset) {
        confirmingReset = true;
        resetBtn.textContent = L("confirmRestore");
        setTimeout(() => { confirmingReset = false; resetBtn.textContent = L("restoreDefault"); }, 3000);
        return;
      }
      const fresh = await api.reset();
      cfg = fresh ?? defaultConfig();
      invalid = false;
      render();
      msg(L("restored"));
    });
    const diagBox = el("div");
    diagBox.id = "diagBox";
    const wrap = group("groupData", [
      row("exportConfig", makeButton(L("exportConfig"), "", () =>
        download(exportConfig(collect()), "dsh-bootscreen-config.json", "application/json"))),
      row("importConfig", (() => {
        const c = el("span");
        c.append(makeButton(L("importConfig"), "", () => importFile.click()), importFile);
        return c;
      })()),
      row("restoreDefault", resetBtn),
      row("diagnostics", makeButton(L("refreshDiagnostics"), "small", () => void refreshDiag())),
      row("copyDiagnostics", makeButton(L("copyDiagnostics"), "small", () => {
        void copyText(JSON.stringify(sanitizeDiagnostics(diag, {
          entryStatus: api.entryStatus(),
          entryProbe: api.entryProbe(),
        }), null, 2));
      })),
      row("copyProbe", makeButton(L("copyProbe"), "small", () =>
        void copyText(JSON.stringify(api.entryProbe(), null, 2)))),
    ]);
    const card = wrap.querySelector(".card") as HTMLElement;
    const diagRow = el("div");
    diagRow.dataset.search = searchText(lang(), "diagnostics") + " " + searchText(lang(), "logTail");
    diagRow.appendChild(diagBox);
    card.appendChild(diagRow);
    return wrap;
  };

  const aboutGroup = () => {
    const p = el("div", "empty", L("aboutText"));
    p.dataset.search = searchText(lang(), "aboutText");
    const wrap = group("groupAbout", []);
    (wrap.querySelector(".card") as HTMLElement).appendChild(p);
    return wrap;
  };

  /* 诊断展示：上次状态 / 入口注入状态 / 日志尾部 / 缓存占用 */
  const updateDiagUI = () => {
    const box = root.querySelector("#diagBox") as HTMLElement | null;
    const usage = root.querySelector("#cacheUsage") as HTMLElement | null;
    const bytes = cacheBytesOf(diag);
    if (usage) usage.textContent = bytes === null ? L("cacheUnknown") : formatBytes(bytes);
    if (!box) return;
    box.innerHTML = "";
    const clean = sanitizeDiagnostics(diag);
    const lines: Array<[string, string]> = [
      [L("lastOutcome"), clean.lastOutcome ? String(clean.lastOutcome) : "—"],
      [L("entryStatus"), api.entryStatus() === "injected" ? L("entryInjected") : L("entryNotFound")],
    ];
    if (!diag) lines.push([L("diagnostics"), L("diagUnavailable")]);
    for (const [k, v] of lines) {
      const r = el("div", "row");
      r.append(el("span", "lab", k), el("span", "", v));
      box.appendChild(r);
    }
    const logs = (clean.logTail as Array<Record<string, unknown>>) ?? [];
    if (logs.length) {
      box.appendChild(el("div", "gtitle", L("logTail")));
      const pre = el("pre", "log", logs.map((e) => JSON.stringify(e)).join("\n"));
      box.appendChild(pre);
    }
  };
  const refreshDiag = async () => {
    try { diag = await api.diagnostics(); } catch { diag = null; }
    updateDiagUI();
  };

  /* ---------- 渲染 / 搜索 ---------- */
  let searchQuery = "";
  const applySearch = () => {
    const q = searchQuery.trim().toLowerCase();
    let anyVisible = false;
    root.querySelectorAll<HTMLElement>("[data-group]").forEach((g) => {
      let groupVisible = false;
      g.querySelectorAll<HTMLElement>("[data-search]").forEach((r) => {
        const hit = !q || (r.dataset.search || "").includes(q);
        r.style.display = hit ? "" : "none";
        if (hit) groupVisible = true;
      });
      g.style.display = groupVisible ? "" : "none";
      if (groupVisible) anyVisible = true;
    });
    const nr = root.querySelector(".noresult") as HTMLElement | null;
    if (nr) nr.style.display = anyVisible ? "none" : "block";
  };

  const render = () => {
    toggleRegistry.length = 0;
    closeDropdown = null;
    root.innerHTML = "";
    const style = el("style");
    style.textContent = CSS;
    const scrim = el("div", "scrim");
    scrim.addEventListener("click", close);
    const sheet = el("div", "sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", L("appName"));
    const head = el("div", "head");
    const mark = el("span", "mark");
    mark.innerHTML = canopyIconSvg(30, "color");
    head.append(mark, el("h2", "", L("appName")));
    sheet.append(head, el("div", "sub", L("subtitle")));
    if (invalid) {
      const banner = el("div", "banner");
      banner.append(
        el("span", "", L("invalidBanner")),
        makeButton(L("restoreDefault"), "small primary", async () => {
          const fresh = await api.reset();
          cfg = fresh ?? defaultConfig();
          invalid = false;
          render();
          msg(L("restored"));
        }),
      );
      sheet.appendChild(banner);
    }
    const search = el("input", "search");
    search.type = "search";
    search.placeholder = L("searchPlaceholder");
    search.value = searchQuery;
    search.addEventListener("input", () => { searchQuery = search.value; applySearch(); });
    sheet.appendChild(search);
    sheet.append(generalGroup(), playbackGroup(), assetsGroup(), iconGroup(), dataGroup(), aboutGroup());
    sheet.appendChild(el("div", "noresult", L("noResults")));
    const bar = el("div", "bar");
    bar.append(
      makeButton(L("save"), "primary", async () => {
        const ok = await api.save(collect());
        if (ok) invalid = false;
        msg(ok ? L("saved") : L("saveFailed"));
      }),
      makeButton(L("preview"), "", async () => {
        // 预览时收起 sheet（P0-4），预览结束恢复
        host.style.display = "none";
        try {
          await Promise.race([
            api.preview(collect()),
            new Promise((r) => setTimeout(r, 20000)),
          ]);
        } catch { /* 预览异常也恢复 */ }
        if (!closed) host.style.display = "";
      }),
      makeButton(L("close"), "", close),
    );
    sheet.appendChild(bar);
    msgEl = el("div", "msg");
    sheet.appendChild(msgEl);
    root.append(style, scrim, sheet);
    applySearch();
    updateDiagUI();
  };

  render();
  void refreshDiag();
  return close;
}
