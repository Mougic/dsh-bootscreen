// settings.ts — 完整设置页（苹果风分组：通用/播放/素材/图标/数据与诊断/关于）
// 自定义 Toggle / 自定义下拉（禁原生 select/checkbox）、设置搜索过滤行、Esc/点遮罩关闭、
// 深色跟随 prefers-color-scheme、中英双语按 cfg.language。预览时收起 sheet、结束恢复。
import {
  allElements, defaultConfig, deriveLegacyFromElements, exportConfig, isAllowedNetworkRef,
  makeMediaElement, makeScene, makeTextElement, textPositionToXY, validateConfig,
  MAX_SCENES, MAX_TOTAL_ELEMENTS,
  type BootConfig, type BootElement, type BootScene, type PlaylistItem,
} from "../core/config.ts";
import { renderElements, type ElementsHandle } from "./overlay.ts";
import { buildIco, buildIcns, buildWindowsIconScript, buildWindowsIconRestoreScript } from "../core/icon-pack.ts";
import { precheckUpload } from "../core/assets.ts";
import { VERSION } from "../core/version.ts";
import { canopyIconSvg, canopySvgSource } from "./icon.ts";
import { normalizeLang, searchText, t, type I18nKey, type Lang } from "./i18n.ts";

export interface SettingsApi {
  save(cfg: BootConfig): Promise<boolean>;
  reset(): Promise<BootConfig | null>;
  importJson(json: string): Promise<BootConfig | null>;
  /** 上传素材；audio 返回 kind:"audio"（设为背景音乐，不进播放列表）。 */
  upload(file: File): Promise<{ id: string; kind: "video" | "image" | "audio"; animated?: boolean } | null>;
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
    firstFrameMs: typeof src.firstFrameMs === "number" ? Math.round(src.firstFrameMs) : undefined,
    immediately: typeof src.immediately === "boolean" ? src.immediately : undefined,
    sceneCount: typeof src.sceneCount === "number" ? src.sceneCount : undefined,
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
.dd-btn{border:1px solid var(--border);border-radius:9px;padding:7px 26px 7px 10px;font-size:14px;min-height:44px;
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
.slider input[type=range]{width:130px;accent-color:var(--blue);height:44px;cursor:pointer}
.slider .val{font-size:13px;color:var(--blue);min-width:64px;min-height:44px;text-align:right;border:0;background:none;cursor:pointer;padding:0 2px;font-variant-numeric:tabular-nums}
.slider .precise{width:76px;min-height:44px}
button.btn{border:0;border-radius:10px;padding:8px 14px;font-size:14px;background:var(--fill);color:var(--text);cursor:pointer;min-height:44px}
button.btn.primary{background:var(--blue);color:#fff}
button.btn.danger{color:var(--red)}
button.btn.small{padding:5px 9px;font-size:13px;min-height:44px}
button.btn:disabled{opacity:.4;cursor:default}
button.btn:active:not(:disabled),.toggle:active,.dd-btn:active,.dd-opt:active{transform:scale(.96);filter:brightness(.94)}
button.btn{transition:transform .08s ease-out,filter .08s ease-out,opacity .15s}
button.btn.busy{opacity:.65;pointer-events:none}
button.btn.busy::before{content:"";display:inline-block;width:12px;height:12px;margin-right:7px;vertical-align:-2px;
  border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:bs-spin .7s linear infinite}
@keyframes bs-spin{to{transform:rotate(360deg)}}
.toast{position:absolute;left:50%;bottom:86px;transform:translate(-50%,12px);z-index:60;max-width:88vw;
  background:rgba(28,28,30,.92);color:#f5f5f7;border-radius:999px;padding:10px 18px;font-size:14px;
  box-shadow:0 12px 36px rgba(0,0,0,.35);opacity:0;pointer-events:none;transition:opacity .18s ease-out,transform .18s ease-out;
  text-align:center;backdrop-filter:blur(16px)}
.toast.show{opacity:1;transform:translate(-50%,0)}
.toast.ok{background:rgba(28,120,60,.94)}
.toast.err{background:rgba(180,20,35,.94)}
.steps{font-size:13px;line-height:1.65;color:var(--text);padding:10px 2px}
.customprev{width:64px;height:64px;border-radius:14px;object-fit:cover;background:var(--fill)}
.bar{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;position:sticky;bottom:0;background:var(--bg);padding:10px 0 4px}
.msg{font-size:12px;color:var(--muted);min-height:16px;margin-top:6px}
.item{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px}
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
.sheet.dropping{outline:3px dashed var(--blue);outline-offset:-10px}
.noresult{display:none;color:var(--muted);font-size:13px;text-align:center;padding:18px 0}
.previewwrap{position:sticky;top:-20px;z-index:20;background:var(--bg);padding:6px 0 10px;margin-bottom:4px}
.previewlabel{font-size:12px;color:var(--muted);font-weight:600;margin:0 4px 6px}
.previewcanvas{position:relative;width:100%;aspect-ratio:16/9;border-radius:16px;overflow:hidden;
  background:radial-gradient(120% 120% at 50% 20%,#2c2c34 0%,#141419 55%,#0b0b0f 100%);
  box-shadow:0 10px 32px rgba(0,0,0,.28);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif}
.previewhint{font-size:12px;color:var(--muted);margin:6px 4px 0;line-height:1.5}
.previewedit{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);z-index:70;width:min(420px,90%);
  border:0;border-radius:12px;padding:11px 14px;font-size:15px;background:rgba(255,255,255,.96);color:#1d1d1f;
  box-shadow:0 12px 36px rgba(0,0,0,.4)}
.catlist{background:var(--card);border-radius:16px;padding:2px 14px}
.catrow{display:flex;align-items:center;gap:12px;width:100%;text-align:left;border:0;background:none;color:var(--text);
  padding:13px 0;border-bottom:1px solid var(--line);cursor:pointer;font-size:15px;min-height:56px}
.catrow:last-child{border-bottom:0}
.catrow:active{opacity:.55}
.catrow .catmain{flex:1;min-width:0}
.catrow .cathint{display:block;color:var(--muted);font-size:12px;margin-top:2px;font-weight:400}
.catrow .catval{color:var(--muted);font-size:13px;flex:none}
.catrow .chev{color:var(--muted);font-size:18px;flex:none}
.backbar{display:flex;align-items:center;gap:8px;margin:2px 0 4px}
.backbtn{border:0;background:none;color:var(--blue);font-size:15px;cursor:pointer;padding:8px 4px;min-height:44px}
.backtitle{font-size:17px;font-weight:600}
.elrow{display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px}
.elrow:last-child{border-bottom:0}
.elrow.selected{background:var(--fill);border-radius:10px;padding-left:8px;padding-right:8px}
.elrow .elmeta{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.badge{font-size:12px;font-weight:600;color:var(--blue);background:rgba(0,113,227,.12);border-radius:999px;padding:3px 9px}
.statusdot{width:10px;height:10px;border-radius:50%;background:var(--green);flex:none}
.statusdot.safe{background:#ff9500}.statusdot.off{background:#8e8e93}.statusdot.bad{background:var(--red)}
.scenebar{display:flex;gap:8px;align-items:center;overflow-x:auto;padding:2px 0 8px;scrollbar-width:none}
.scenechip{display:flex;align-items:center;gap:2px;flex:none;border:1px solid var(--border);background:var(--card);
  border-radius:999px;padding:2px 4px 2px 12px;min-height:44px;color:var(--text);font-size:13px}
.scenechip.selected{border-color:var(--blue);color:var(--blue);font-weight:600;box-shadow:0 0 0 1px var(--blue) inset}
.scenechip .chipname{border:0;background:none;color:inherit;font-size:13px;cursor:pointer;min-height:44px;padding:0 4px;font-weight:inherit}
.scenechip .chipbtn{border:0;background:none;color:var(--muted);cursor:pointer;min-width:36px;min-height:44px;font-size:14px;padding:0 2px}
.scenechip .chipbtn:disabled{opacity:.3;cursor:default}
.scenechip input{width:90px;min-height:36px}
.addscene{flex:none;border:1px dashed var(--border);background:none;color:var(--blue);border-radius:999px;
  min-height:44px;padding:0 14px;cursor:pointer;font-size:13px}
.ninegrid{display:grid;grid-template-columns:repeat(3,44px);gap:6px;flex:none}
.ninegrid button{width:44px;height:44px;border-radius:10px;border:1px solid var(--border);background:var(--input);
  cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.ninegrid button i{width:8px;height:8px;border-radius:50%;background:var(--muted);display:block}
.ninegrid button.active{border-color:var(--blue);background:rgba(0,113,227,.12)}
.ninegrid button.active i{background:var(--blue)}
.caticon{width:32px;height:32px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;color:#fff}
.caticon svg{width:19px;height:19px}
.guide{white-space:pre-wrap;font-size:13px;line-height:1.7;padding:10px 2px}
.previewhead{display:flex;align-items:center;justify-content:space-between;gap:8px}
input[type=color]{width:52px;height:44px;border:1px solid var(--border);border-radius:9px;background:var(--input);padding:2px;cursor:pointer}
`;

export function openSettings(
  cfgIn: BootConfig,
  api: SettingsApi,
  opts: { invalid?: boolean } = {},
): () => void {
  // 打开即归一化：旧配置（v1）自动迁移为元素模型，预览与编辑都以 elements 为准
  let cfg: BootConfig = validateConfig(JSON.parse(JSON.stringify(cfgIn))).config;
  let view = "home"; // 一级模块按钮→二级设置：home=模块列表，其余为模块 id
  let sceneIndex = 0; // 当前编辑画面；画布与二级设置只作用于该画面
  const scene = (): BootScene => cfg.scenes[Math.min(sceneIndex, cfg.scenes.length - 1)];
  const els = (): BootElement[] => scene().elements;
  let selectedElementId: string | null = els()[0]?.id ?? null;
  let previewHandle: ElementsHandle | null = null;
  let invalid = !!opts.invalid;
  let diag: unknown = null;
  let thumbObserver: IntersectionObserver | null = null;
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
      /* B3+A4：拖放/粘贴/文件选择共用上传：逐个预检大小（超限不发请求），音频设 BGM，其余进列表 */
  const handleUploadFiles = async (files: File[]) => {
    if (!files.length) return;
    let okCount = 0;
    let lastAnimated = false;
    let lastAudio = false;
    for (const f of files) {
      const pre = precheckUpload(f.size, f.type || f.name);
      if (!pre.ok) {
        msg(`${L("uploadTooLarge")}（${formatBytes(f.size)} > ${formatBytes(pre.limit)}）`, "err");
        continue;
      }
      msg(L("uploading"));
      const saved = await api.upload(f);
      if (!saved) { msg(L("uploadFailed"), "err"); continue; }
      okCount += 1;
      lastAnimated = !!saved.animated;
      lastAudio = saved.kind === "audio";
      if (saved.kind === "audio") { cfg.audio.bgm.ref = saved.id; syncBgmToElement(); }
      else {
        cfg.playlist.push({ id: saved.id, kind: saved.kind, source: "local", ref: saved.id, durationMs: 4000, muted: true, animated: !!saved.animated });
        syncPlaylistToElements();
      }
    }
    if (okCount > 0) {
      render();
      const base = lastAudio ? L("bgmUploaded") : lastAnimated ? L("animatedUploaded") : L("uploaded");
      msg(okCount > 1 ? `${base} ×${okCount}` : base, "ok");
    }
  };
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

  /* 滑杆全覆盖：右侧取值+单位，点按取值输入精确值（唯一裸数字入口）。
     preciseMax 允许精确输入超出滑杆行程（如裁剪终点滑杆 0–600s、精确可到 3600s）。 */
  const makeSlider = (get: () => number, set: (v: number) => void, min: number, max: number, step: number,
    fmt: (v: number) => string, preciseMax = max) => {
    const wrap = el("div", "slider");
    const input = el("input");
    input.type = "range";
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.value = String(Math.min(max, Math.max(min, get())));
    input.setAttribute("aria-label", fmt(get()));
    const val = el("button", "val", fmt(get()));
    val.type = "button";
    val.title = L("preciseValue");
    val.setAttribute("aria-label", L("preciseValue"));
    input.addEventListener("input", () => { set(Number(input.value)); val.textContent = fmt(get()); });
    val.addEventListener("click", () => {
      const precise = el("input", "precise");
      precise.type = "number";
      precise.min = String(min); precise.max = String(preciseMax); precise.step = String(step);
      precise.value = String(get());
      precise.setAttribute("aria-label", L("preciseValue"));
      val.replaceWith(precise);
      precise.focus(); precise.select();
      let done = false;
      const commit = () => {
        if (done) return; done = true;
        const v = Number(precise.value);
        if (Number.isFinite(v)) set(Math.min(preciseMax, Math.max(min, v)));
        input.value = String(Math.min(max, Math.max(min, get())));
        val.textContent = fmt(get());
        precise.replaceWith(val);
      };
      precise.addEventListener("change", commit);
      precise.addEventListener("blur", commit);
      precise.addEventListener("keydown", (e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") { e.stopPropagation(); done = true; precise.replaceWith(val); }
      });
    });
    wrap.append(input, val);
    return wrap;
  };

  /* 文字位置九宫格选择器（3×3，触控 44px） */
  const NINE_POSITIONS = [
    "top-left", "top-center", "top-right",
    "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right",
  ] as const;
  const makeNineGrid = (getXY: () => { x: number; y: number }, setPos: (pos: string) => void, label: string) => {
    const grid = el("div", "ninegrid");
    grid.setAttribute("role", "radiogroup");
    grid.setAttribute("aria-label", label);
    const { x, y } = getXY();
    let best = "bottom-center"; let bestD = Infinity;
    for (const pos of NINE_POSITIONS) {
      const xy = textPositionToXY(pos);
      const d = (xy.x - x) ** 2 + (xy.y - y) ** 2;
      if (d < bestD) { bestD = d; best = pos; }
    }
    for (const pos of NINE_POSITIONS) {
      const b = el("button", pos === best ? "active" : "");
      b.type = "button";
      b.dataset.position = pos;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(pos === best));
      b.title = pos;
      b.appendChild(el("i"));
      b.addEventListener("click", () => setPos(pos));
      grid.appendChild(b);
    }
    return grid;
  };

  const makeButton = (text: string, cls: string, onClick: () => void | Promise<void>) => {
    const b = el("button", `btn ${cls}`, text);
    b.type = "button";
    b.addEventListener("click", () => {
      if (b.disabled || b.classList.contains("busy")) return;
      let result: void | Promise<void>;
      try { result = onClick(); } catch { msg(L("actionFailed"), "err"); return; }
      if (result && typeof (result as Promise<void>).then === "function") {
        // 异步按钮即时反馈：忙碌转圈 + 禁用防连点，完成恢复（成功/失败由各 handler toast）
        const original = b.textContent;
        b.classList.add("busy");
        b.disabled = true;
        b.setAttribute("aria-busy", "true");
        b.textContent = text === L("save") ? L("saving") : L("working");
        void (result as Promise<void>).catch(() => msg(L("actionFailed"), "err")).finally(() => {
          b.classList.remove("busy");
          b.disabled = false;
          b.removeAttribute("aria-busy");
          if (b.isConnected && b.textContent !== original) b.textContent = original;
        });
      }
    });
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
  const group = (titleKey: I18nKey, rows: Node[], cat = "") => {
    const wrap = el("section");
    wrap.dataset.group = "1";
    if (cat) wrap.dataset.cat = cat;
    wrap.appendChild(el("div", "gtitle", L(titleKey)));
    const card = el("div", "card");
    rows.forEach((r) => card.appendChild(r));
    wrap.appendChild(card);
    return wrap;
  };

  let msgEl: HTMLElement | null = null;
  let toastEl: HTMLElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** 即时反馈 toast：固定浮在底部按钮栏上方（旧版消息在页面最底部、滚动时看不见=「没反馈」）。 */
  const msg = (text: string, kind: "ok" | "err" | "info" = "info") => {
    if (msgEl) msgEl.textContent = text;
    if (!toastEl || !toastEl.isConnected) {
      toastEl = el("div", "toast");
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      root.appendChild(toastEl);
    }
    toastEl.textContent = (kind === "ok" ? "✓ " : kind === "err" ? "✕ " : "") + text;
    toastEl.className = "toast show" + (kind === "info" ? "" : " " + kind);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastEl) toastEl.className = "toast"; }, 2800);
  };
  const collect = (): BootConfig => {
    deriveLegacyFromElements(cfg); // scenes 为权威，兼容字段由第一画面派生回写
    cfg.showSettingsEntry = cfg.entryMode !== "never";
    const v = validateConfig(JSON.parse(JSON.stringify(cfg)));
    return v.ok ? v.config : JSON.parse(JSON.stringify(cfg));
  };
  /* 实时预览：设置改动即反映到顶部预览画布（与启动层共用 renderElements） */
  const refreshPreview = () => {
    try { previewHandle?.update(cfg, els()); } catch { /* 预览失败不影响设置 */ }
  };
  /* 兼容视图（playlist/bgm）按当前画面刷新：二级设置只作用于选中画面 */
  const refreshLegacyViews = () => {
    cfg.playlist = els()
      .filter((e) => e.playback === "sequence" && e.kind !== "text" && e.kind !== "audio" && e.ref)
      .map((e) => ({
        id: e.id.replace(/^el-/, "") || e.id,
        kind: e.kind === "video" ? "video" as const : "image" as const,
        source: e.source ?? "local", ref: e.ref as string,
        durationMs: e.durationMs ?? 4000,
        muted: !(e.kind === "video" && e.soundEnabled),
        animated: e.kind === "animated",
      }));
    const bgm = els().find((e) => e.kind === "audio");
    cfg.audio.bgm = bgm && bgm.ref
      ? { enabled: bgm.soundEnabled, ref: bgm.ref, volume: bgm.volume }
      : { enabled: false, ref: null, volume: 0 };
  };
  const syncBgmToElement = () => {
    const idx = els().findIndex((e) => e.kind === "audio");
    if (!cfg.audio.bgm.ref) { if (idx >= 0) els().splice(idx, 1); return; }
    const ref = cfg.audio.bgm.ref;
    const source = /^https:\/\//i.test(ref) ? "network" as const : "local" as const;
    if (idx >= 0) {
      Object.assign(els()[idx], { source, ref, soundEnabled: cfg.audio.bgm.enabled, volume: cfg.audio.bgm.volume });
    } else {
      els().push(makeMediaElement("audio", source, ref, {
        id: "el-bgm", x: 92, y: 8, w: 12, h: 8,
        soundEnabled: cfg.audio.bgm.enabled, volume: cfg.audio.bgm.volume,
      }));
    }
  };
  const syncPlaylistToElements = () => {
    const seq: BootElement[] = cfg.playlist.map((item) => {
      const kind = item.kind === "video" ? "video" as const : item.animated ? "animated" as const : "image" as const;
      const found = els().find((e) => e.id === `el-${item.id}`) ??
        els().find((e) => e.playback === "sequence" && e.ref === item.ref && e.kind === kind);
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
    const rest = els().filter((e) => !seq.includes(e) &&
      !(e.playback === "sequence" && e.kind !== "text" && e.kind !== "audio"));
    scene().elements = [...seq, ...rest];
  };
  const kindLabel = (kind: BootElement["kind"]) => L(
    kind === "text" ? "elText" : kind === "image" ? "elImage" : kind === "animated" ? "elAnimated"
      : kind === "video" ? "elVideo" : "elAudio");
  /* B3+A4：拖放/粘贴/文件选择共用上传：逐个预检大小（超限不发请求），音频设 BGM，其余进列表 */
  const handleUploadFiles = async (files: File[]) => {
    if (!files.length) return;
    let okCount = 0;
    let lastAnimated = false;
    let lastAudio = false;
    for (const f of files) {
      const pre = precheckUpload(f.size, f.type || f.name);
      if (!pre.ok) {
        msg(`${L("uploadTooLarge")}（${formatBytes(f.size)} > ${formatBytes(pre.limit)}）`, "err");
        continue;
      }
      msg(L("uploading"));
      const saved = await api.upload(f);
      if (!saved) { msg(L("uploadFailed"), "err"); continue; }
      okCount += 1;
      lastAnimated = !!saved.animated;
      lastAudio = saved.kind === "audio";
      if (saved.kind === "audio") { cfg.audio.bgm.ref = saved.id; syncBgmToElement(); }
      else {
        cfg.playlist.push({ id: saved.id, kind: saved.kind, source: "local", ref: saved.id, durationMs: 4000, muted: true, animated: !!saved.animated });
        syncPlaylistToElements();
      }
    }
    if (okCount > 0) {
      render();
      const base = lastAudio ? L("bgmUploaded") : lastAnimated ? L("animatedUploaded") : L("uploaded");
      msg(okCount > 1 ? `${base} ×${okCount}` : base, "ok");
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    if (closed || host.style.display === "none") return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return; // 纯文本粘贴不拦截
    e.preventDefault();
    void handleUploadFiles(files);
  };
  document.addEventListener("paste", onPaste);
  const close = () => {
    if (closed) return;
    closed = true;
    previewHandle?.destroy(); previewHandle = null;
    thumbObserver?.disconnect();
    thumbObserver = null;
    try { document.removeEventListener("paste", onPaste); } catch { /* ignore */ }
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
      msg(L("copied"), "ok");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        msg(L("copied"), "ok");
      } catch { msg(L("copyFailed"), "err"); }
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
    row("entryMode", makeToggle("entryMode",
      () => cfg.entryMode !== "never",
      (v) => { cfg.entryMode = v ? "always" : "never"; cfg.showSettingsEntry = v; },
      L("entryMode")), "entryHint"),
    row("faviconSync", makeToggle("faviconSync", () => cfg.faviconSync, (v) => (cfg.faviconSync = v), L("faviconSync")), "faviconSyncHint"),
    row("probeInterval", makeSlider(() => cfg.readiness.probeIntervalMs,
      (v) => (cfg.readiness.probeIntervalMs = Math.round(v)), 100, 5000, 50, (v) => `${Math.round(v)}ms`), "probeIntervalHint"),
  ], "general");

  const playbackGroup = () => {
    const sc = scene();
    const ms = (v: number) => `${Math.round(v)}ms`;
    return group("groupPlayback", [
      row("scenePlayMode", makeDropdown(
        [
          { value: "loop", label: L("sceneLoop") },
          { value: "single", label: L("sceneSingle") },
          { value: "once", label: L("sceneOnce") },
        ],
        () => cfg.scenePlayMode,
        (v) => (cfg.scenePlayMode = v as BootConfig["scenePlayMode"]),
        L("scenePlayMode"),
      )),
      row("sceneDuration", makeSlider(() => sc.durationMs, (v) => (sc.durationMs = Math.round(v)),
        500, 60000, 100, (v) => `${(v / 1000).toFixed(1)}s`)),
      row("enterAnim", makeDropdown(
        [
          { value: "none", label: L("animNone") },
          { value: "fade", label: L("animFade") },
          { value: "slide-up", label: L("animSlideUp") },
          { value: "zoom", label: L("animZoom") },
          { value: "blur", label: L("animBlur") },
        ],
        () => sc.enterAnim,
        (v) => (sc.enterAnim = v as BootScene["enterAnim"]),
        L("enterAnim"),
      ), "animHint"),
      row("enterMs", makeSlider(() => sc.enterMs, (v) => (sc.enterMs = Math.round(v)), 0, 1000, 10, ms)),
      row("exitAnim", makeDropdown(
        [
          { value: "none", label: L("animNone") },
          { value: "fade", label: L("animFadeOut") },
          { value: "slide-down", label: L("animSlideDown") },
          { value: "zoom", label: L("animZoom") },
        ],
        () => sc.exitAnim,
        (v) => (sc.exitAnim = v as BootScene["exitAnim"]),
        L("exitAnim"),
      )),
      row("exitMs", makeSlider(() => sc.exitMs, (v) => (sc.exitMs = Math.round(v)), 0, 1000, 10, ms)),
      row("fallbackMs", makeSlider(() => cfg.timing.fallbackMs, (v) => (cfg.timing.fallbackMs = Math.round(v)), 1000, 15000, 100, ms)),
      row("hardLimitMs", makeSlider(() => cfg.timing.hardLimitMs, (v) => (cfg.timing.hardLimitMs = Math.round(v)), 2000, 30000, 100, ms)),
      row("minShowMs", makeSlider(() => cfg.timing.minShowMs, (v) => (cfg.timing.minShowMs = Math.round(v)), 0, 5000, 100, ms)),
      row("fadeOutMs", makeSlider(() => cfg.timing.fadeOutMs, (v) => (cfg.timing.fadeOutMs = Math.round(v)), 250, 400, 10, ms)),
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
      row("mediaFit", makeDropdown(
        [
          { value: "cover", label: L("fitCover") },
          { value: "contain", label: L("fitContain") },
          { value: "blur", label: L("fitBlur") },
        ],
        () => cfg.display.fit,
        (v) => {
          cfg.display.fit = v as BootConfig["display"]["fit"];
          els().forEach((e) => { if (e.kind !== "text" && e.kind !== "audio") e.fit = cfg.display.fit; });
          refreshPreview();
        },
        L("mediaFit"),
      ), "mediaFitHint"),
      row("progressLine", makeToggle("progressLine", () => cfg.display.progressLine,
        (v) => (cfg.display.progressLine = v), L("progressLine")), "progressLineHint"),
    ], "playback");
  };

  const soundGroup = () => {
    refreshLegacyViews();
    const bgmFile = el("input");
    bgmFile.type = "file";
    bgmFile.accept = "audio/*";
    bgmFile.hidden = true;
    bgmFile.addEventListener("change", async () => {
      const f = bgmFile.files?.[0];
      if (!f) return;
      const pre = precheckUpload(f.size, f.type || f.name);
      if (!pre.ok) { msg(`${L("uploadTooLarge")}（${formatBytes(f.size)} > ${formatBytes(pre.limit)}）`, "err"); return; }
      msg(L("uploading"));
      const saved = await api.upload(f);
      if (!saved || saved.kind !== "audio") { msg(L("uploadFailed"), "err"); return; }
      cfg.audio.bgm.ref = saved.id;
      syncBgmToElement();
      render();
      msg(L("bgmUploaded"), "ok");
    });
    const bgmCtl = el("span");
    bgmCtl.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    const bgmState = el("span", "", cfg.audio.bgm.ref ? L("bgmSet") : L("bgmNone"));
    bgmState.style.cssText = "color:var(--muted);font-size:12px";
    bgmCtl.append(
      bgmState,
      makeButton(L("bgmUpload"), "small", () => bgmFile.click()),
      ...(cfg.audio.bgm.ref ? [makeButton(L("bgmClear"), "small danger", () => { cfg.audio.bgm.ref = null; cfg.audio.bgm.enabled = false; syncBgmToElement(); render(); msg(L("bgmNone"), "ok"); })] : []),
      bgmFile,
    );
    return group("groupSound", [
      row("videoSound", makeToggle("videoSound", () => cfg.audio.videoSound, (v) => (cfg.audio.videoSound = v), L("videoSound")), "audioGateHint"),
      row("volume", makeSlider(() => cfg.audio.volume, (v) => (cfg.audio.volume = v), 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`)),
      row("bgmEnabled", makeToggle("bgmEnabled", () => cfg.audio.bgm.enabled, (v) => { cfg.audio.bgm.enabled = v; syncBgmToElement(); refreshPreview(); }, L("bgmEnabled"))),
      row("bgmVolume", makeSlider(() => cfg.audio.bgm.volume, (v) => { cfg.audio.bgm.volume = v; syncBgmToElement(); refreshPreview(); }, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`)),
      row("bgmUpload", bgmCtl),
    ], "sound");
  };

  const thumbUrl = (item: PlaylistItem) => item.source === "network"
    ? `/bootscreen/cache?url=${encodeURIComponent(item.ref)}`
    : `/bootscreen/asset?id=${encodeURIComponent(item.ref)}`;

  const assetsGroup = () => {
    refreshLegacyViews(); // 素材列表=当前画面轮播组
    const file = el("input");
    file.type = "file";
    file.multiple = true;
    file.accept = "image/gif,image/webp,image/png,image/jpeg,video/*,audio/*,.gif,.webp,.apng";
    file.hidden = true;
    file.addEventListener("change", () => {
      const files = [...(file.files ?? [])];
      file.value = "";
      void handleUploadFiles(files);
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
        if (!isAllowedNetworkRef(ref)) { msg(L("networkInvalid"), "err"); return; }
        cfg.playlist.push({
          id: `net-${Date.now().toString(36)}`, kind: networkKind, source: "network",
          ref, durationMs: 4000, muted: true,
        });
        syncPlaylistToElements();
        render();
        msg(L("networkAdded"), "ok");
      }),
    );

    const listBox = el("div");
    if (!cfg.playlist.length) listBox.appendChild(el("div", "empty", L("emptyPlaylist")));
    cfg.playlist.forEach((item, i) => {
      const div = el("div", "item");
      div.dataset.search = `${item.kind} ${item.source} ${searchText(lang(), "itemSound")} ${searchText(lang(), "itemDuration")}`;
      let thumb: HTMLElement;
      // A6 懒加载：先不设 src，进视口才加载；多条视频不再同时 preload
      if (item.kind === "video") {
        const v = el("video", "thumb");
        v.dataset.thumbSrc = thumbUrl(item);
        v.dataset.thumbKind = "video";
        v.muted = true;
        v.playsInline = true;
        v.preload = "none";
        thumb = v;
      } else {
        const img = el("img", "thumb");
        img.dataset.thumbSrc = thumbUrl(item);
        img.dataset.thumbKind = "image";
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
        el("div", "kind", `${item.kind === "video" ? L("kindVideo") : item.animated ? L("kindAnimated") : L("kindImage")} · ${item.source === "network" ? L("network") : L("local")}`),
      );
      const dur = makeSlider(() => item.durationMs / 1000,
        (v) => { item.durationMs = Math.round(v * 1000); syncPlaylistToElements(); refreshPreview(); },
        0.5, 60, 0.5, (v) => `${v.toFixed(1)}s`);
      dur.title = L("itemDuration");
      const soundWrap = el("span", "sound");
      if (item.kind === "video") {
        soundWrap.append(
          el("span", "", L("itemSound")),
          makeToggle(`sound-${item.id}`, () => !item.muted, (v) => { item.muted = !v; syncPlaylistToElements(); refreshPreview(); }, L("itemSound")),
        );
      }
      const up = makeButton("↑", "small", () => {
        if (i === 0) return;
        [cfg.playlist[i - 1], cfg.playlist[i]] = [cfg.playlist[i], cfg.playlist[i - 1]];
        syncPlaylistToElements(); render(); msg(L("moved"), "ok");
      });
      up.title = L("moveUp"); up.disabled = i === 0;
      const down = makeButton("↓", "small", () => {
        if (i >= cfg.playlist.length - 1) return;
        [cfg.playlist[i + 1], cfg.playlist[i]] = [cfg.playlist[i], cfg.playlist[i + 1]];
        syncPlaylistToElements(); render(); msg(L("moved"), "ok");
      });
      down.title = L("moveDown"); down.disabled = i >= cfg.playlist.length - 1;
      let confirming = false;
      const del = makeButton(L("deleteItem"), "small danger", async () => {
        if (!confirming) {
          confirming = true;
          del.textContent = L("confirmDelete");
          msg(L("confirmHint"));
          setTimeout(() => { confirming = false; del.textContent = L("deleteItem"); }, 3000);
          return;
        }
        let ok = true;
        if (item.source === "local") ok = await api.deleteAsset(item.ref); // 同步删 host 文件，不留孤儿
        cfg.playlist.splice(i, 1);
        syncPlaylistToElements();
        render();
        msg(ok ? L("deleted") : L("deleteFailed"), ok ? "ok" : "err");
      });
      div.append(thumb, meta, dur, soundWrap, up, down, del);
      listBox.appendChild(div);
    });

    // A6：IntersectionObserver 懒加载缩略图；视频取首帧截成图片后释放 video 元素
    const loadThumb = (node: HTMLElement) => {
      const src = node.dataset.thumbSrc;
      if (!src || node.dataset.thumbLoaded) return;
      node.dataset.thumbLoaded = "1";
      if (node.dataset.thumbKind === "video") {
        const v = node as HTMLVideoElement;
        v.preload = "metadata";
        v.addEventListener("loadeddata", () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = 112; canvas.height = 72;
            const ctx2d = canvas.getContext("2d");
            if (!ctx2d || !v.videoWidth) throw new Error("no-frame");
            ctx2d.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = el("img", "thumb");
            img.alt = "";
            img.src = canvas.toDataURL("image/jpeg", 0.7);
            v.replaceWith(img);
            try { v.removeAttribute("src"); v.load(); } catch { /* 已替换释放 video */ }
          } catch {
            v.pause(); // 截帧失败保留首帧画面（不摘 src 以免清帧），停播释放解码
            v.preload = "none";
          }
        }, { once: true });
        v.src = src;
      } else {
        (node as HTMLImageElement).src = src;
      }
    };
    const thumbNodes = [...listBox.querySelectorAll<HTMLElement>("[data-thumb-src]")];
    if (typeof IntersectionObserver === "function") {
      thumbObserver?.disconnect();
      thumbObserver = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            loadThumb(e.target as HTMLElement);
            thumbObserver?.unobserve(e.target);
          }
        }
      }, { rootMargin: "200px" });
      thumbNodes.forEach((n) => thumbObserver?.observe(n));
    } else {
      thumbNodes.forEach(loadThumb); // 无 IO 的旧环境直接加载
    }

    const cacheCtl = el("span");
    cacheCtl.style.cssText = "display:flex;gap:8px;align-items:center";
    const usage = el("span", "", "");
    usage.id = "cacheUsage";
    usage.style.cssText = "color:var(--muted);font-size:13px";
    cacheCtl.append(
      usage,
      makeButton(L("clearCache"), "small", async () => {
        const r = await api.clearCache();
        msg(r ? L("cacheCleared") : L("cacheClearFailed"), r ? "ok" : "err");
        void refreshDiag();
      }),
      makeButton(L("cleanupOrphans"), "small", async () => {
        const keepIds = [...new Set([
          ...cfg.playlist.filter((p) => p.source === "local").map((p) => p.ref),
          ...allElements(cfg).filter((e) => e.source === "local" && e.ref).map((e) => e.ref as string),
        ])];
        if (cfg.audio.bgm.ref && !/^https:\/\//i.test(cfg.audio.bgm.ref)) keepIds.push(cfg.audio.bgm.ref);
        const r: any = await api.cleanupOrphans(keepIds);
        if (r) {
          const n = typeof r.removed === "number" ? r.removed : typeof r.count === "number" ? r.count : null;
          msg(n === null ? L("orphansCleaned") : `${L("orphansCleaned")}（${n}）`, "ok");
        } else msg(L("orphansFailed"), "err");
      }),
    );

    const wrap = group("groupAssets", [
      row("uploadAsset", (() => {
        const c = el("span");
        c.append(makeButton(L("uploadAsset"), "", () => file.click()), file);
        return c;
      })(), "dropHint"),
      row("networkUrl", netCtl),
      row("cacheEnabled", makeToggle("cacheEnabled", () => cfg.cache.enabled, (v) => (cfg.cache.enabled = v), L("cacheEnabled"))),
      row("cacheLimit", makeSlider(() => cfg.cache.maxBytes / 1024 / 1024,
        (v) => (cfg.cache.maxBytes = Math.round(v) * 1024 * 1024), 0, 1024, 10, (v) => `${Math.round(v)}MB`)),
      row("cacheUsage", cacheCtl),
    ], "assets");
    const card = wrap.querySelector(".card") as HTMLElement;
    const listRow = el("div");
    listRow.dataset.search = searchText(lang(), "groupAssets") + " " +
      searchText(lang(), "itemSound") + " " + searchText(lang(), "itemDuration") + " video image local network";
    listRow.appendChild(listBox);
    card.appendChild(listRow);
    return wrap;
  };

  /* ---------- 元素编辑（类目：元素） ---------- */
  const selectedEl = (): BootElement | null =>
    els().find((e) => e.id === selectedElementId) ?? els()[0] ?? null;
  const elChanged = () => { deriveLegacyFromElements(cfg); refreshPreview(); };

  const buildElementEditor = (box: HTMLElement) => {
    const makeEl = el; // 工厂函数别名（下文 item 为当前元素）
    box.innerHTML = "";
    const item = selectedEl();
    if (!item) { box.appendChild(el2Empty()); return; }
    selectedElementId = item.id;
    const head = makeEl("div", "gtitle", `${L("selectedElement")}：${kindLabel(item.kind)}`);
    box.appendChild(head);
    const card = makeEl("div", "card");
    const rows: Node[] = [
      row("elVisible", makeToggle(`elvis-${item.id}`, () => item.visible,
        (v) => { item.visible = v; elChanged(); }, L("elVisible"))),
      row("elX", makeSlider(() => item.x, (v) => { item.x = Math.round(v); elChanged(); }, 0, 100, 1, (v) => `${Math.round(v)}%`)),
      row("elY", makeSlider(() => item.y, (v) => { item.y = Math.round(v); elChanged(); }, 0, 100, 1, (v) => `${Math.round(v)}%`)),
      row("elW", makeSlider(() => item.w, (v) => { item.w = Math.round(v); elChanged(); }, 2, 100, 1, (v) => `${Math.round(v)}%`)),
      row("elH", makeSlider(() => item.h, (v) => { item.h = Math.round(v); elChanged(); }, 2, 100, 1, (v) => `${Math.round(v)}%`)),
      row("elRotation", makeSlider(() => item.rotation, (v) => { item.rotation = Math.round(v); elChanged(); }, -180, 180, 1, (v) => `${Math.round(v)}°`)),
      row("elOpacity", makeSlider(() => item.opacity, (v) => { item.opacity = v; elChanged(); }, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`)),
    ];
    if (item.kind === "text") {
      const contentInput = makeEl("input");
      contentInput.type = "text"; contentInput.maxLength = 200; contentInput.value = item.content ?? "";
      contentInput.addEventListener("input", () => { item.content = contentInput.value; elChanged(); });
      const colorInput = makeEl("input");
      colorInput.type = "color"; colorInput.value = item.color ?? "#f5f5f7";
      colorInput.setAttribute("aria-label", L("elColor"));
      colorInput.addEventListener("input", () => { item.color = colorInput.value; elChanged(); });
      rows.push(
        row("textContent", contentInput, "textVarsHint"),
        row("textPosition", makeNineGrid(
          () => ({ x: item.x, y: item.y }),
          (pos) => { const xy = textPositionToXY(pos); item.x = xy.x; item.y = xy.y; elChanged(); render(); },
          L("textPosition"),
        )),
        row("elColor", colorInput),
        row("textFontSize", makeSlider(() => item.fontSize ?? 15, (v) => { item.fontSize = v; elChanged(); }, 10, 48, 1, (v) => `${Math.round(v)}px`)),
        row("textAlign", makeDropdown(
          [{ value: "left", label: L("alignLeft") }, { value: "center", label: L("alignCenter") }, { value: "right", label: L("alignRight") }],
          () => item.align ?? "center",
          (v) => { item.align = v as BootElement["align"]; elChanged(); },
          L("textAlign"),
        )),
      );
    } else {
      if (item.kind !== "audio") rows.push(row("elPlayback", makeDropdown(
        [{ value: "sequence", label: L("playbackSequence") }, { value: "always", label: L("playbackAlways") }],
        () => item.playback,
        (v) => { item.playback = v as BootElement["playback"]; elChanged(); },
        L("elPlayback"),
      )));
      if (item.kind !== "audio") {
        rows.push(row("mediaFit", makeDropdown(
          [{ value: "cover", label: L("fitCover") }, { value: "contain", label: L("fitContain") }, { value: "blur", label: L("fitBlur") }],
          () => item.fit ?? "cover",
          (v) => { item.fit = v as BootElement["fit"]; elChanged(); render(); },
          L("mediaFit"),
        ), "mediaFitHint"));
      }
      if (item.kind === "image" || item.kind === "animated") {
        rows.push(row("elDuration", makeSlider(
          () => (item.durationMs ?? 4000) / 1000,
          (v) => { item.durationMs = Math.round(v * 1000); elChanged(); },
          0.5, 60, 0.5, (v) => `${v.toFixed(1)}s`)));
      }
      if (item.kind === "video" || item.kind === "audio") {
        rows.push(
          row("trimStart", makeSlider(
            () => item.trimStartMs / 1000,
            (v) => {
              const start = Math.round(v * 1000);
              if (item.trimEndMs !== null && item.trimEndMs <= start) { msg(L("trimInvalid"), "err"); return; }
              item.trimStartMs = start; elChanged();
            }, 0, 600, 0.5, (v) => `${v.toFixed(1)}s`, 3600), "trimHint"),
          row("trimEnd", makeSlider(
            () => (item.trimEndMs ?? 0) / 1000,
            (v) => {
              if (v > 0 && Math.round(v * 1000) <= item.trimStartMs) { msg(L("trimInvalid"), "err"); return; }
              item.trimEndMs = v > 0 ? Math.round(v * 1000) : null; elChanged();
            }, 0, 600, 0.5, (v) => v > 0 ? `${v.toFixed(1)}s` : "∞", 3600)),
          row("elSound", makeToggle(`elsound-${item.id}`, () => item.soundEnabled,
            (v) => { item.soundEnabled = v; elChanged(); }, L("elSound")), "audioGateHint"),
          row("elVolume", makeSlider(() => item.volume, (v) => { item.volume = v; elChanged(); }, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`)),
        );
      }
    }
    rows.forEach((r) => card.appendChild(r));
    box.appendChild(card);
  };
  const el2Empty = () => el("div", "empty", L("emptyElements"));

  const elementsGroup = () => {
    const addCtl = el("span");
    addCtl.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    addCtl.appendChild(makeButton(L("addTextElement"), "small", () => {
      if (allElements(cfg).length >= MAX_TOTAL_ELEMENTS) { msg(L("elementLimit"), "err"); return; }
      const created = makeTextElement({
        id: `el-text-${Date.now().toString(36)}`, x: 50, y: 50, content: L("elText"),
      });
      els().push(created);
      selectedElementId = created.id;
      elChanged(); render(); msg(L("elementAdded"), "ok");
    }));
    // 从已有素材引用添加媒体元素（图片/动图/视频/声音，含其他画面已用素材）
    refreshLegacyViews();
    const refs: Array<{ kind: BootElement["kind"]; source: "local" | "network"; ref: string; label: string }> = [];
    for (const e of allElements(cfg)) {
      if (e.kind === "text" || !e.ref) continue;
      if (refs.some((r) => r.ref === e.ref && r.kind === e.kind)) continue;
      refs.push({
        kind: e.kind, source: e.source ?? "local", ref: e.ref,
        label: `${kindLabel(e.kind)} · ${e.source === "network" ? L("network") : e.ref.slice(0, 18)}`,
      });
    }
    for (const item of cfg.playlist) {
      if (refs.some((r) => r.ref === item.ref)) continue;
      refs.push({
        kind: item.kind === "video" ? "video" : item.animated ? "animated" : "image",
        source: item.source, ref: item.ref,
        label: `${kindLabel(item.kind === "video" ? "video" : item.animated ? "animated" : "image")} · ${item.source === "network" ? L("network") : item.ref.slice(0, 18)}`,
      });
    }
    if (cfg.audio.bgm.ref) {
      refs.push({
        kind: "audio", source: /^https:\/\//i.test(cfg.audio.bgm.ref) ? "network" : "local",
        ref: cfg.audio.bgm.ref, label: `${L("elAudio")} · ${cfg.audio.bgm.ref.slice(0, 18)}`,
      });
    }
    if (refs.length) {
      addCtl.appendChild(makeDropdown(
        [{ value: "", label: L("addMediaElement") },
          ...refs.map((r, i) => ({ value: String(i), label: r.label }))],
        () => "",
        (v) => {
          const r = refs[Number(v)];
          if (!r) return;
          if (allElements(cfg).length >= MAX_TOTAL_ELEMENTS) { msg(L("elementLimit"), "err"); return; }
          const created = makeMediaElement(r.kind as Exclude<BootElement["kind"], "text">, r.source, r.ref, {
            id: `el-${r.kind}-${Date.now().toString(36)}`,
            x: 50, y: 50, w: r.kind === "audio" ? 14 : 46, h: r.kind === "audio" ? 9 : 46,
            playback: "always", fit: cfg.display.fit,
          });
          els().push(created);
          selectedElementId = created.id;
          elChanged(); render(); msg(L("elementAdded"), "ok");
        },
        L("addMediaElement"),
      ));
    }
    const wrap = group("groupScene", [
      row("addMediaElement", addCtl, refs.length ? "previewHint" : "noMediaToAdd"),
    ], "scene");
    const card = wrap.querySelector(".card") as HTMLElement;
    const listBox = el("div");
    listBox.id = "elementList";
    if (!els().length) listBox.appendChild(el2Empty());
    els().forEach((item, i) => {
      const div = el("div", "elrow" + (item.id === selectedElementId ? " selected" : ""));
      div.dataset.elementId = item.id;
      div.dataset.search = `${item.kind} ${searchText(lang(), "groupElements")}`;
      const snippet = item.kind === "text" ? (item.content ?? "") :
        item.source === "network" ? L("network") : (item.ref ?? "").slice(0, 24);
      const meta = el("span", "elmeta", `${kindLabel(item.kind)} · ${snippet}`);
      const pick = makeButton(L("selectedElement"), "small", () => {
        selectedElementId = item.id;
        previewHandle?.setSelected(item.id);
        render();
      });
      const up = makeButton("↑", "small", () => {
        if (i >= els().length - 1) return;
        [els()[i + 1], els()[i]] = [els()[i], els()[i + 1]];
        elChanged(); render();
      });
      up.title = L("layerUp"); up.disabled = i >= els().length - 1;
      const down = makeButton("↓", "small", () => {
        if (i === 0) return;
        [els()[i - 1], els()[i]] = [els()[i], els()[i - 1]];
        elChanged(); render();
      });
      down.title = L("layerDown"); down.disabled = i === 0;
      const dup = makeButton(L("duplicateElement"), "small", () => {
        if (allElements(cfg).length >= MAX_TOTAL_ELEMENTS) { msg(L("elementLimit"), "err"); return; }
        const copy: BootElement = JSON.parse(JSON.stringify(item));
        copy.id = `${item.id}-copy-${Date.now().toString(36)}`.slice(0, 80);
        copy.x = Math.min(100, copy.x + 4); copy.y = Math.min(100, copy.y + 4);
        els().splice(i + 1, 0, copy);
        selectedElementId = copy.id;
        elChanged(); render(); msg(L("elementAdded"), "ok");
      });
      const del = makeButton(L("deleteItem"), "small danger", () => {
        els().splice(i, 1);
        if (selectedElementId === item.id) selectedElementId = els()[0]?.id ?? null;
        elChanged(); render(); msg(L("elementDeleted"), "ok");
      });
      div.append(meta, pick, up, down, dup, del);
      listBox.appendChild(div);
    });
    card.appendChild(listBox);
    const editorBox = el("div");
    editorBox.id = "elementEditor";
    card.appendChild(editorBox);
    buildElementEditor(editorBox);
    return wrap;
  };

  const toBytes = (v: unknown): Uint8Array => {
    if (typeof v === "string") return new TextEncoder().encode(v);
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    return new TextEncoder().encode(String(v ?? ""));
  };

  /* 自定义桌面图标状态（跨 render 保留；只存 object URL，不上传 host） */
  let customIconUrl: string | null = null;

  /** 任意图片源 → 指定边长 PNG（居中裁方形，自定义图标与内置 SVG 共用）。 */
  const pngFromUrl = (url: string, size: number): Promise<Uint8Array> => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size; canvas.height = size;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) throw new Error("no-2d-context");
        const side = Math.min(img.naturalWidth || size, img.naturalHeight || size);
        const sx = ((img.naturalWidth || side) - side) / 2;
        const sy = ((img.naturalHeight || side) - side) / 2;
        ctx2d.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        canvas.toBlob(async (blob) => {
          if (!blob) { reject(new Error("toBlob-failed")); return; }
          resolve(new Uint8Array(await blob.arrayBuffer()));
        }, "image/png");
      } catch (e) { reject(e); }
    };
    img.onerror = () => reject(new Error("image-load-failed"));
    img.src = url;
  });

  const iconPngs = async () => {
    const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
    if (customIconUrl) {
      return Promise.all(sizes.map(async (size) => ({ size, bytes: await pngFromUrl(customIconUrl as string, size) })));
    }
    const url = URL.createObjectURL(new Blob([canopySvgSource(512)], { type: "image/svg+xml" }));
    try {
      return await Promise.all(sizes.map(async (size) => ({ size, bytes: await pngFromUrl(url, size) })));
    } finally { URL.revokeObjectURL(url); }
  };

  /** 直接下载单个 .ico：Windows 手动换桌面图标最短路径。 */
  const downloadIco = async () => {
    try {
      const pngs = await iconPngs();
      download(toBytes(buildIco(pngs.filter((x) => x.size <= 256))),
        customIconUrl ? "dsh-custom-icon.ico" : "dsh-bootscreen.ico", "image/x-icon");
      msg(L("icoDownloaded"), "ok");
    } catch { msg(L("packFailed"), "err"); }
  };

  const downloadIconPack = async () => {
    try {
      const pngs = await iconPngs();
      const ico = toBytes(buildIco(pngs.filter((x) => x.size <= 256)));
      const icns = toBytes(buildIcns(pngs));
      const zip = buildStoreZip([
        { name: "icon.ico", data: ico },
        { name: "icon.icns", data: icns },
        ...(customIconUrl ? [] : [{ name: "icon.svg", data: new TextEncoder().encode(canopySvgSource(512)) }]),
        ...pngs.map((x) => ({ name: `png/icon-${x.size}.png`, data: x.bytes })),
        { name: "windows-set-icon.ps1", data: toBytes(buildWindowsIconScript()) },
        { name: "windows-restore-icon.ps1", data: toBytes(buildWindowsIconRestoreScript()) },
      ]);
      download(zip, customIconUrl ? "dsh-custom-icons.zip" : "dsh-bootscreen-icons.zip", "application/zip");
      msg(L("packDone"), "ok");
    } catch {
      msg(L("packFailed"), "err");
    }
  };

  const iconGroup = () => {
    const prev = el("div", "iconprev");
    if (customIconUrl) {
      const fig = el("figure");
      const img = el("img", "customprev");
      img.src = customIconUrl;
      img.alt = "";
      fig.append(img, el("figcaption", "", L("customIcon")));
      prev.appendChild(fig);
    } else {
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
    }
    const iconFile = el("input");
    iconFile.type = "file";
    iconFile.accept = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";
    iconFile.hidden = true;
    iconFile.addEventListener("change", () => {
      const f = iconFile.files?.[0];
      if (!f) return;
      if (f.size > 10 * 1024 * 1024) { msg(L("customIconFailed"), "err"); return; }
      const url = URL.createObjectURL(f);
      const probe = new Image();
      probe.onload = () => {
        if (customIconUrl) URL.revokeObjectURL(customIconUrl);
        customIconUrl = url;
        render();
        msg(L("customIconReady"), "ok");
      };
      probe.onerror = () => { URL.revokeObjectURL(url); msg(L("customIconFailed"), "err"); };
      probe.src = url;
    });
    const customCtl = el("span");
    customCtl.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    customCtl.append(
      makeButton(L("customIconUpload"), "small", () => iconFile.click()),
      ...(customIconUrl ? [makeButton(L("useBuiltinIcon"), "small", () => {
        if (customIconUrl) URL.revokeObjectURL(customIconUrl);
        customIconUrl = null;
        render();
        msg(L("builtinIconReady"), "ok");
      })] : []),
      iconFile,
    );
    const steps = el("div", "steps", L("iconSteps"));
    steps.dataset.search = searchText(lang(), "iconSteps");
    const wrap = group("groupIcon", [
      row("iconPreview", prev),
      row("customIcon", customCtl, "customIconHint"),
      row("downloadIco", makeButton(L("downloadIco"), "primary", () => downloadIco())),
      row("downloadPack", makeButton(customIconUrl ? L("downloadCustomPack") : L("downloadPack"), "", () => downloadIconPack())),
      row("downloadScript", makeButton(L("downloadScript"), "", () => {
        download(toBytes(buildWindowsIconScript()), "dsh-bootscreen-set-icon.ps1", "text/plain");
        msg(L("scriptDownloaded"), "ok");
      }), "scriptRisk"),
      row("downloadRestore", makeButton(L("downloadRestore"), "", () => {
        download(toBytes(buildWindowsIconRestoreScript()), "dsh-bootscreen-restore-icon.ps1", "text/plain");
        msg(L("restoreDownloaded"), "ok");
      })),
      row("faviconSync", makeToggle("faviconSync", () => cfg.faviconSync, (v) => (cfg.faviconSync = v), L("faviconSync")), "faviconSyncHint"),
    ], "icon");
    const card = wrap.querySelector(".card") as HTMLElement;
    card.insertBefore(steps, card.firstChild);
    return wrap;
  };

  const dataGroup = () => {
    const importFile = el("input");
    importFile.type = "file";
    importFile.accept = "application/json";
    importFile.hidden = true;
    importFile.addEventListener("change", async () => {
      const f = importFile.files?.[0];
      if (!f) return;
      msg(L("working"));
      const imported = await api.importJson(await f.text());
      if (imported) { cfg = validateConfig(imported).config; sceneIndex = 0; selectedElementId = els()[0]?.id ?? null; invalid = false; render(); msg(L("importOk"), "ok"); }
      else msg(L("importFailed"), "err");
    });
    let confirmingReset = false;
    const resetBtn = makeButton(L("restoreDefault"), "danger", async () => {
      if (!confirmingReset) {
        confirmingReset = true;
        resetBtn.textContent = L("confirmRestore");
        msg(L("confirmHint"));
        setTimeout(() => { confirmingReset = false; resetBtn.textContent = L("restoreDefault"); }, 3000);
        return;
      }
      const fresh = await api.reset();
      cfg = validateConfig(fresh ?? defaultConfig()).config;
      sceneIndex = 0; selectedElementId = els()[0]?.id ?? null;
      invalid = false;
      render();
      msg(L("restored"), "ok");
    });
    const diagBox = el("div");
    diagBox.id = "diagBox";
    const wrap = group("groupData", [
      row("exportConfig", makeButton(L("exportConfig"), "", () => {
        download(exportConfig(collect()), "dsh-bootscreen-config.json", "application/json");
        msg(L("exported"), "ok");
      })),
      row("importConfig", (() => {
        const c = el("span");
        c.append(makeButton(L("importConfig"), "", () => importFile.click()), importFile);
        return c;
      })()),
      row("restoreDefault", resetBtn),
      row("diagnostics", makeButton(L("refreshDiagnostics"), "small", async () => {
        await refreshDiag();
        msg(diag ? L("diagRefreshed") : L("diagUnavailable"), diag ? "ok" : "err");
      })),
      row("copyDiagnostics", makeButton(L("copyDiagnostics"), "small", () => {
        void copyText(JSON.stringify(sanitizeDiagnostics(diag, {
          entryStatus: api.entryStatus(),
          entryProbe: api.entryProbe(),
        }), null, 2));
      })),
      row("copyProbe", makeButton(L("copyProbe"), "small", () =>
        void copyText(JSON.stringify(api.entryProbe(), null, 2)))),
    ], "data");
    const card = wrap.querySelector(".card") as HTMLElement;
    const diagRow = el("div");
    diagRow.dataset.search = searchText(lang(), "diagnostics") + " " + searchText(lang(), "logTail");
    diagRow.appendChild(diagBox);
    card.appendChild(diagRow);
    return wrap;
  };

  /* 说明与关于：内置说明（中英双语离线）+ 建议收集（Issues 外链用户点击/复制诊断/模板）+ 关于 */
  const helpGroup = () => {
    const wrap = group("groupHelp", [], "help");
    const card = wrap.querySelector(".card") as HTMLElement;
    const section = (titleKey: I18nKey, body: Node, searchKeys: I18nKey[]) => {
      const t = el("div", "gtitle", L(titleKey));
      t.dataset.search = searchKeys.map((k) => searchText(lang(), k)).join(" ");
      const b = el("div");
      b.dataset.search = t.dataset.search;
      b.appendChild(body);
      card.append(t, b);
    };
    section("guideTitle", el("div", "guide", L("guideBody")), ["guideTitle", "guideBody"]);
    const feedback = el("div");
    feedback.appendChild(el("div", "guide", L("feedbackHint")));
    const fbBar = el("div");
    fbBar.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;padding:4px 0 10px";
    const issues = el("a", "btn primary", L("openIssues")) as HTMLAnchorElement;
    issues.href = "https://github.com/Mougic/dsh-bootscreen/issues";
    issues.target = "_blank";
    issues.rel = "noopener noreferrer";
    issues.style.cssText = "text-decoration:none;display:inline-flex;align-items:center;min-height:44px;border-radius:10px;padding:8px 14px;background:var(--blue);color:#fff;font-size:14px";
    fbBar.append(
      issues,
      makeButton(L("copyDiagnostics"), "small", () => {
        void copyText(JSON.stringify(sanitizeDiagnostics(diag, {
          entryStatus: api.entryStatus(),
          entryProbe: api.entryProbe(),
        }), null, 2));
      }),
      makeButton(L("copySuggestionTemplate"), "small", () =>
        void copyText(L("suggestionTemplate").replace("{version}", `v${VERSION}`))),
    );
    feedback.appendChild(fbBar);
    section("feedbackTitle", feedback, ["feedbackTitle", "feedbackHint", "openIssues"]);
    const about = el("div");
    about.appendChild(el("div", "guide", L("aboutText")));
    const aboutRow = (label: string, value: string) => {
      const r = el("div", "row");
      r.append(el("span", "lab", label), el("span", "", value));
      return r;
    };
    about.append(
      aboutRow(L("appName"), `v${VERSION}`),
      aboutRow(L("aboutLicense"), "MIT"),
      aboutRow(L("aboutRepo"), "github.com/Mougic/dsh-bootscreen"),
      aboutRow(L("sceneCount"), String(cfg.scenes.length)),
    );
    /* 更新指引：裸 Git URL 重装会因依赖规格未变化被安装器拒绝，必须带版本标签 */
    const ver = sanitizeDiagnostics(diag).version;
    const updateUrl = "https://github.com/Mougic/dsh-bootscreen.git#v" + (ver ?? VERSION);
    about.appendChild(el("div", "guide", L("updateHint")));
    const urlRow = el("div", "row");
    const urlText = el("span", "", updateUrl);
    urlText.style.wordBreak = "break-all";
    urlRow.append(urlText, makeButton(L("copyUpdateUrl"), "small", () => void copyText(updateUrl)));
    about.appendChild(urlRow);
    section("groupAbout", about, ["groupAbout", "aboutText", "updateHint", "updateTitle"]);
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
      [L("firstFrameMs"), typeof clean.firstFrameMs === "number" ? `${clean.firstFrameMs}ms` : "—"],
      [L("sceneCount"), String(cfg.scenes.length)],
    ];
    if (clean.immediately === true) lines.push([L("diagnostics"), L("immediatelyNote")]);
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

  /* ---------- 类目钻入导航 + 实时预览画布 + 搜索 ---------- */
  let searchQuery = "";
  const CAT_ICONS: Record<string, { bg: string; path: string }> = {
    scene: { bg: "#0071e3", path: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M3 17l5-4 4 3 3-2 6 4"/>' },
    playback: { bg: "#bf5af2", path: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>' },
    assets: { bg: "#ff9500", path: '<path d="M4 8a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>' },
    sound: { bg: "#ff2d55", path: '<path d="M4 10v4h3l5 4V6l-5 4z"/><path d="M15.5 9.5a4 4 0 0 1 0 5M18 7a7.5 7.5 0 0 1 0 10"/>' },
    general: { bg: "#8e8e93", path: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>' },
    icon: { bg: "#34c759", path: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M7 16c3-5 7-5 10 0"/>' },
    data: { bg: "#5e5ce6", path: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>' },
    help: { bg: "#64d2ff", path: '<path d="M5 4h13a1 1 0 0 1 1 1v15H6a1 1 0 0 1-1-1z"/><path d="M5 16a2 2 0 0 1 2-2h12"/>' },
  };
  const CATEGORIES: Array<{ id: string; title: I18nKey; hint: I18nKey; value: () => string }> = [
    { id: "scene", title: "groupScene", hint: "catHintScene", value: () => `${cfg.scenes.length}` },
    { id: "playback", title: "groupPlayback", hint: "catHintPlayback", value: () => `${cfg.timing.fallbackMs / 1000}s` },
    { id: "assets", title: "groupAssets", hint: "catHintAssets", value: () => String(cfg.playlist.length) },
    { id: "sound", title: "groupSound", hint: "catHintSound", value: () => cfg.audio.videoSound || cfg.audio.bgm.enabled ? "" : "off" },
    { id: "general", title: "groupGeneral", hint: "catHintGeneral", value: () => cfg.entryMode === "never" ? "Alt+Shift+B" : L("entryAlways") },
    { id: "icon", title: "groupIcon", hint: "catHintIcon", value: () => "" },
    { id: "data", title: "groupData", hint: "catHintData", value: () => "" },
    { id: "help", title: "groupHelp", hint: "catHintHelp", value: () => `v${VERSION}` },
  ];
  const applyView = () => {
    const q = searchQuery.trim().toLowerCase();
    const catList = root.querySelector(".catlist") as HTMLElement | null;
    const backBar = root.querySelector(".backbar") as HTMLElement | null;
    if (catList) catList.style.display = !q && view === "home" ? "" : "none";
    if (backBar) backBar.style.display = !q && view !== "home" ? "" : "none";
    let anyVisible = false;
    root.querySelectorAll<HTMLElement>("[data-group]").forEach((g) => {
      if (q) {
        // 搜索时跨类目平铺命中行（类目钻入不挡搜索）
        let groupVisible = false;
        g.querySelectorAll<HTMLElement>("[data-search]").forEach((r) => {
          const hit = (r.dataset.search || "").includes(q);
          r.style.display = hit ? "" : "none";
          if (hit) groupVisible = true;
        });
        g.style.display = groupVisible ? "" : "none";
        if (groupVisible) anyVisible = true;
      } else {
        g.querySelectorAll<HTMLElement>("[data-search]").forEach((r) => { r.style.display = ""; });
        const show = view !== "home" && g.dataset.cat === view;
        g.style.display = show ? "" : "none";
        if (show) anyVisible = true;
      }
    });
    const nr = root.querySelector(".noresult") as HTMLElement | null;
    if (nr) nr.style.display = q && !anyVisible ? "block" : "none";
    const backTitle = root.querySelector(".backtitle") as HTMLElement | null;
    if (backTitle) {
      const cat = CATEGORIES.find((c) => c.id === view);
      backTitle.textContent = cat ? L(cat.title) : "";
    }
  };
  const applySearch = applyView;

  const render = () => {
    thumbObserver?.disconnect();
    thumbObserver = null;
    previewHandle?.destroy(); previewHandle = null;
    toggleRegistry.length = 0;
    closeDropdown = null;
    root.innerHTML = "";
    const style = el("style");
    style.textContent = CSS;
    const scrim = el("div", "scrim");
    scrim.addEventListener("click", close);
    const sheet = el("div", "sheet");
    sheet.setAttribute("role", "dialog");
    sheet.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        sheet.classList.add("dropping");
      }
    });
    sheet.addEventListener("dragleave", () => sheet.classList.remove("dropping"));
    sheet.addEventListener("drop", (e) => {
      sheet.classList.remove("dropping");
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) {
        e.preventDefault();
        void handleUploadFiles(files);
      }
    });
    // 任意设置改动实时反映预览画布（控件 setter 已同步元素，这里兜底刷新）
    sheet.addEventListener("input", () => queueMicrotask(refreshPreview));
    sheet.addEventListener("click", () => setTimeout(refreshPreview, 0));
    sheet.setAttribute("aria-label", L("appName"));
    const head = el("div", "head");
    const mark = el("span", "mark");
    mark.innerHTML = canopyIconSvg(30, "color");
    const statusKind = invalid ? "bad" : !cfg.enabled ? "off" : cfg.safeMode ? "safe" : "";
    const statusDot = el("span", "statusdot" + (statusKind ? " " + statusKind : ""));
    statusDot.title = invalid ? L("statusInvalid") : !cfg.enabled ? L("statusDisabled")
      : cfg.safeMode ? L("statusSafe") : L("statusEnabled");
    statusDot.setAttribute("aria-label", statusDot.title);
    head.append(mark, el("h2", "", L("appName")), el("span", "badge", `v${VERSION}`), statusDot);
    sheet.append(head, el("div", "sub", L("subtitle")));
    if (invalid) {
      const banner = el("div", "banner");
      banner.append(
        el("span", "", L("invalidBanner")),
        makeButton(L("restoreDefault"), "small primary", async () => {
          const fresh = await api.reset();
          cfg = validateConfig(fresh ?? defaultConfig()).config;
          sceneIndex = 0; selectedElementId = els()[0]?.id ?? null;
          invalid = false;
          render();
          msg(L("restored"), "ok");
        }),
      );
      sheet.appendChild(banner);
    }
    /* 实时预览画布 sticky 常驻顶部（一级/二级页都在）：与启动层共用 renderElements，
       可直接拖动编辑；上方画面条新增/复制/删除/排序/改名；全屏预览看真实比例。 */
    const previewWrap = el("div", "previewwrap");
    const previewHead = el("div", "previewhead");
    previewHead.append(
      el("div", "previewlabel", L("previewCanvas")),
      makeButton(L("fullscreenPreview"), "small", async () => {
        host.style.display = "none";
        try {
          await Promise.race([api.preview(collect()), new Promise((r) => setTimeout(r, 20000))]);
        } catch { /* 预览异常也恢复 */ }
        if (!closed) host.style.display = "";
      }),
    );
    previewWrap.appendChild(previewHead);
    const sceneBar = el("div", "scenebar");
    sceneBar.setAttribute("aria-label", L("sceneBar"));
    cfg.scenes.forEach((sc, i) => {
      const chip = el("span", "scenechip" + (i === sceneIndex ? " selected" : ""));
      chip.dataset.sceneId = sc.id;
      const nameBtn = el("button", "chipname", sc.name);
      nameBtn.type = "button";
      nameBtn.addEventListener("click", () => {
        sceneIndex = i;
        selectedElementId = els()[0]?.id ?? null;
        render();
      });
      chip.appendChild(nameBtn);
      if (i === sceneIndex) {
        const mkChipBtn = (label: string, title: string, fn: () => void, disabled = false) => {
          const b = el("button", "chipbtn", label);
          b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.disabled = disabled;
          b.addEventListener("click", fn);
          return b;
        };
        chip.append(
          mkChipBtn("✎", L("renameScene"), () => {
            const input = el("input");
            input.type = "text"; input.maxLength = 40; input.value = sc.name;
            input.setAttribute("aria-label", L("renameScene"));
            nameBtn.replaceWith(input);
            input.focus(); input.select();
            let done = false;
            const commit = () => {
              if (done) return; done = true;
              sc.name = input.value.trim().slice(0, 40) || sc.name;
              render();
            };
            input.addEventListener("change", commit);
            input.addEventListener("blur", commit);
            input.addEventListener("keydown", (e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") { e.stopPropagation(); done = true; render(); }
            });
          }),
          mkChipBtn("‹", L("moveUp"), () => {
            if (i === 0) return;
            [cfg.scenes[i - 1], cfg.scenes[i]] = [cfg.scenes[i], cfg.scenes[i - 1]];
            sceneIndex = i - 1; render();
          }, i === 0),
          mkChipBtn("›", L("moveDown"), () => {
            if (i >= cfg.scenes.length - 1) return;
            [cfg.scenes[i + 1], cfg.scenes[i]] = [cfg.scenes[i], cfg.scenes[i + 1]];
            sceneIndex = i + 1; render();
          }, i >= cfg.scenes.length - 1),
          mkChipBtn("⧉", L("duplicateScene"), () => {
            if (cfg.scenes.length >= MAX_SCENES) { msg(L("sceneLimit"), "err"); return; }
            if (allElements(cfg).length + sc.elements.length > MAX_TOTAL_ELEMENTS) { msg(L("elementLimit"), "err"); return; }
            const copy: BootScene = JSON.parse(JSON.stringify(sc));
            copy.id = `scene-${Date.now().toString(36)}`;
            copy.name = `${sc.name} 2`.slice(0, 40);
            copy.elements.forEach((e, k) => { e.id = `${e.id}-c${Date.now().toString(36)}${k}`.slice(0, 80); });
            cfg.scenes.splice(i + 1, 0, copy);
            sceneIndex = i + 1;
            selectedElementId = els()[0]?.id ?? null;
            render(); msg(L("sceneAdded"), "ok");
          }),
          mkChipBtn("✕", L("deleteScene"), () => {
            if (cfg.scenes.length <= 1) { msg(L("sceneLastOne"), "err"); return; }
            cfg.scenes.splice(i, 1);
            sceneIndex = Math.max(0, Math.min(sceneIndex, cfg.scenes.length - 1));
            selectedElementId = els()[0]?.id ?? null;
            render(); msg(L("sceneDeleted"), "ok");
          }),
        );
      }
      sceneBar.appendChild(chip);
    });
    const addSceneBtn = el("button", "addscene", `+ ${L("addScene")}`);
    addSceneBtn.type = "button";
    addSceneBtn.addEventListener("click", () => {
      if (cfg.scenes.length >= MAX_SCENES) { msg(L("sceneLimit"), "err"); return; }
      if (allElements(cfg).length >= MAX_TOTAL_ELEMENTS) { msg(L("elementLimit"), "err"); return; }
      const created = makeScene({
        id: `scene-${Date.now().toString(36)}`,
        name: `${L("sceneBar")} ${cfg.scenes.length + 1}`,
        elements: [makeTextElement({ id: `el-text-${Date.now().toString(36)}`, x: 50, y: 86 })],
      });
      cfg.scenes.push(created);
      sceneIndex = cfg.scenes.length - 1;
      selectedElementId = els()[0]?.id ?? null;
      render(); msg(L("sceneAdded"), "ok");
    });
    sceneBar.appendChild(addSceneBtn);
    previewWrap.appendChild(sceneBar);
    const previewCanvas = el("div", "previewcanvas");
    previewCanvas.setAttribute("aria-label", L("previewCanvas"));
    previewWrap.appendChild(previewCanvas);
    previewWrap.appendChild(el("div", "previewhint", L("previewHint")));
    sheet.appendChild(previewWrap);

    const search = el("input", "search");
    search.type = "search";
    search.placeholder = L("searchPlaceholder");
    search.value = searchQuery;
    search.addEventListener("input", () => { searchQuery = search.value; applyView(); });
    sheet.appendChild(search);

    /* 类目列表（简洁高级：具体选择点进类目再操作） */
    const catList = el("nav", "catlist");
    catList.setAttribute("aria-label", L("searchPlaceholder"));
    for (const cat of CATEGORIES) {
      const btn = el("button", "catrow");
      btn.type = "button";
      btn.dataset.catNav = cat.id;
      const main = el("span", "catmain", L(cat.title));
      main.appendChild(el("span", "cathint", L(cat.hint)));
      const iconTile = el("span", "caticon");
      const iconDef = CAT_ICONS[cat.id];
      if (iconDef) {
        iconTile.style.background = iconDef.bg;
        iconTile.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconDef.path}</svg>`;
      }
      btn.append(iconTile, main, el("span", "catval", cat.value()), el("span", "chev", "›"));
      btn.addEventListener("click", () => { view = cat.id; applyView(); sheet.scrollTop = 0; });
      catList.appendChild(btn);
    }
    sheet.appendChild(catList);
    const backBar = el("div", "backbar");
    const backBtn = el("button", "backbtn", `‹ ${L("back")}`);
    backBtn.type = "button";
    backBtn.addEventListener("click", () => { view = "home"; render(); });
    backBar.append(backBtn, el("span", "backtitle", ""));
    sheet.appendChild(backBar);

    sheet.append(elementsGroup(), playbackGroup(), assetsGroup(), soundGroup(), generalGroup(), iconGroup(), dataGroup(), helpGroup());
    sheet.appendChild(el("div", "noresult", L("noResults")));
    const bar = el("div", "bar");
    bar.append(
      makeButton(L("save"), "primary", async () => {
        const ok = await api.save(collect());
        if (ok) invalid = false;
        msg(ok ? L("saved") : L("saveFailed"), ok ? "ok" : "err");
      }),
      makeButton(L("fullscreenPreview"), "", async () => {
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

    // 挂载实时预览（编辑模式不出声；拖动直接改元素坐标，结束刷新编辑控件）
    previewHandle = renderElements(previewCanvas, cfg, {
      editable: true,
      elements: els(),
      selectedId: selectedElementId,
      pinnedSequenceId: selectedElementId,
      onSelect: (id) => {
        selectedElementId = id;
        if (view === "home" && !searchQuery.trim()) { view = "scene"; applyView(); }
        root.querySelectorAll<HTMLElement>(".elrow").forEach((r) =>
          r.classList.toggle("selected", r.dataset.elementId === id));
        const box = root.querySelector("#elementEditor") as HTMLElement | null;
        if (box) buildElementEditor(box);
      },
      onChange: () => { deriveLegacyFromElements(cfg); },
      onChangeEnd: () => { deriveLegacyFromElements(cfg); render(); },
      onEditText: (item) => {
        previewCanvas.querySelector(".previewedit")?.remove();
        const input = el("input", "previewedit");
        input.type = "text"; input.maxLength = 200; input.value = item.content ?? "";
        input.setAttribute("aria-label", L("editTextContent"));
        const commit = () => {
          item.content = input.value;
          deriveLegacyFromElements(cfg);
          input.remove();
          render();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") { e.stopPropagation(); input.remove(); }
        });
        input.addEventListener("blur", commit);
        input.addEventListener("pointerdown", (e) => e.stopPropagation());
        previewCanvas.appendChild(input);
        input.focus(); input.select();
      },
    });
    applyView();
    updateDiagUI();
  };

  render();
  void refreshDiag();
  return close;
}
