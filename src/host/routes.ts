// routes.ts — 本地路由：config / probe / asset / log / diagnostics / cache（loopback 守卫）
// 禁用时仍注册 config/probe（client 需获知禁用决定，且设置页要能重新启用）；
// 这是对架构「禁用不注册」的保守修正：不注册则 client 无法区分禁用与宿主未就绪。
import type { IncomingMessage, ServerResponse } from "node:http";
import { defaultConfig, importConfig, isAllowedNetworkRef, validateConfig } from "../core/config.ts";
import { parseSafety } from "../core/safety.ts";
import { ASSET_LIMITS, sniffAsset } from "../core/assets.ts";
import { formatContentRange, formatUnsatisfiableRange, parseRange } from "../core/range.ts";
import { urlHostOnly } from "../core/cache.ts";
import { guardRequest, readBody, sendBodyError, sendJson } from "./http-guard.ts";
import {
  appendLog, cleanupOrphans, clearNetworkCache, deleteAsset, getCachedNetworkAsset,
  listAssets, loadConfig, networkCacheUsage, openAsset, putCachedNetworkAsset,
  readLogTail, saveAsset, saveConfig,
} from "./store.ts";

export const PATHS = {
  config: "/bootscreen/config",
  probe: "/bootscreen/probe",
  asset: "/bootscreen/asset",
  log: "/bootscreen/log",
  diagnostics: "/bootscreen/diagnostics",
  cache: "/bootscreen/cache",
} as const;

// ---- 路由注册状态（host/index 写入，diagnostics 读取；index 再导出 getRouteState） ----
export interface RouteState {
  routesRegistered: boolean;
  reason?: string;
  retrying: boolean;
  attempts: number;
  startedAt?: number;
  deadlineAt?: number;
  lastAttemptAt?: number;
  stopped?: boolean; // 重试总时长到限后停
}
let routeState: RouteState = { routesRegistered: false, retrying: false, attempts: 0 };
export function setRouteState(patch: Partial<RouteState>): void {
  routeState = { ...routeState, ...patch };
}
export function getRouteState(): RouteState {
  return { ...routeState };
}

export function resolveService(ctx: any, name: string): any {
  if (!ctx) return null;
  try { if (typeof ctx.get === "function") { const s = ctx.get(name); if (s) return s; } } catch { /* ignore */ }
  try { if (ctx[name]) return ctx[name]; } catch { /* ignore */ }
  return null;
}

async function safetyFor(configEnabled: boolean, configSafe: boolean) {
  // env + config；argv 层待 CLI 容忍度真机验证后启用（P2）
  return parseSafety({ env: process.env, config: { enabled: configEnabled, safeMode: configSafe } });
}

interface Servable {
  mime: string;
  size: number;
  readRange(start: number, end: number): Promise<Buffer>;
}

/** 按 Range 头分块流出（206/416/200），大文件不整读进内存。 */
async function serveWithRange(
  req: IncomingMessage, res: ServerResponse, file: Servable, extraHeaders: Record<string, string> = {},
): Promise<void> {
  const range = parseRange(req.headers?.range, file.size);
  if (range && range.kind !== "range") {
    res.statusCode = 416;
    res.setHeader("Content-Range", formatUnsatisfiableRange(file.size));
    res.setHeader("Accept-Ranges", "bytes");
    return sendJson(res, 416, { code: "RANGE_NOT_SATISFIABLE" });
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : file.size - 1;
  res.statusCode = range ? 206 : 200;
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", String(Math.max(0, end - start + 1)));
  if (range) res.setHeader("Content-Range", formatContentRange(start, end, file.size));
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  const CHUNK = 512 * 1024;
  let pos = start;
  while (pos <= end) {
    if ((res as any).writableEnded || (res as any).destroyed) return;
    const slice = await file.readRange(pos, Math.min(end, pos + CHUNK - 1));
    if (slice.length === 0) break;
    pos += slice.length;
    if (pos > end) { res.end(slice); return; }
    if (!res.write(slice) && typeof (res as any).once === "function") {
      await new Promise<void>((resolve) => (res as any).once("drain", resolve)); // 背压：慢客户端不积压内存
    }
  }
  res.end();
}

export const NETWORK_FETCH_TIMEOUT_MS = 3000;
export const NETWORK_FETCH_MAX_BYTES = 100 * 1024 * 1024;

/**
 * 拉取网络直链：https+非内网逐跳校验（含重定向）、3s 总超时、100MB 上限、嗅探类型。
 * 任何失败抛错由路由转 502，绝不阻塞启动层（client 超时跳过）。
 */
export async function fetchNetworkAsset(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = NETWORK_FETCH_TIMEOUT_MS,
  maxBytes = NETWORK_FETCH_MAX_BYTES,
): Promise<{ bytes: Buffer; ext: string; mime: string; kind: string }> {
  let current = url;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop <= 3; hop++) {
    if (!isAllowedNetworkRef(current)) throw new Error("NETWORK_REF_NOT_ALLOWED");
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("NETWORK_TIMEOUT");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response: Response;
    try {
      response = await fetchImpl(current, { redirect: "manual", signal: controller.signal });
    } finally { clearTimeout(timer); }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === 3) throw new Error("NETWORK_REDIRECT_FAILED");
      current = new URL(location, current).toString();
      continue; // 下一跳重新校验 https/非内网，防重定向 SSRF
    }
    if (!response.ok) throw new Error(`NETWORK_HTTP_${response.status}`);
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error("NETWORK_TOO_LARGE");
    const chunks: Buffer[] = [];
    let size = 0;
    const bodyTimer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
    try {
      if (response.body) {
        const reader = (response.body as any).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          size += chunk.length;
          if (size > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } throw new Error("NETWORK_TOO_LARGE"); }
          chunks.push(chunk);
        }
      } else {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.length > maxBytes) throw new Error("NETWORK_TOO_LARGE");
        chunks.push(buf);
        size = buf.length;
      }
    } finally { clearTimeout(bodyTimer); }
    const bytes = Buffer.concat(chunks, size);
    const sniff = sniffAsset(bytes);
    if (!sniff || (sniff.kind !== "video" && sniff.kind !== "image")) throw new Error("NETWORK_UNSUPPORTED_TYPE");
    return { bytes, ext: sniff.ext, mime: sniff.mime, kind: sniff.kind };
  }
  throw new Error("NETWORK_REDIRECT_FAILED");
}

export interface HandlerOptions {
  fetchImpl?: typeof fetch;
  getRouteState?: () => RouteState;
}

export function createHandlers(options: HandlerOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const routeStateOf = options.getRouteState ?? getRouteState;

  const config = async (req: IncomingMessage, res: ServerResponse) => {
    const guard = guardRequest(req, ["GET", "POST"], 256 * 1024);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      if ((req.method || "GET").toUpperCase() === "GET") {
        const loaded = await loadConfig();
        const safety = await safetyFor(loaded.config.enabled, loaded.config.safeMode);
        return sendJson(res, 200, { config: loaded.config, invalid: loaded.invalid, safety });
      }
      const raw = (await readBody(req, 256 * 1024)).toString("utf8");
      let payload: any;
      try { payload = JSON.parse(raw || "{}"); } catch { return sendJson(res, 400, { code: "BAD_JSON" }); }
      if (payload?.action === "reset") {
        const cfg = defaultConfig();
        const ok = await saveConfig(cfg);
        void appendLog("config-reset");
        return sendJson(res, ok ? 200 : 500, { config: cfg, safety: await safetyFor(cfg.enabled, cfg.safeMode) });
      }
      if (payload?.action === "import") {
        const v = importConfig(typeof payload.json === "string" ? payload.json : "");
        if (!v.ok) { void appendLog("config-invalid", { code: v.errors[0] ?? "invalid" }); return sendJson(res, 400, { code: "CONFIG_INVALID", errors: v.errors }); }
        const ok = await saveConfig(v.config);
        return sendJson(res, ok ? 200 : 500, { config: v.config, safety: await safetyFor(v.config.enabled, v.config.safeMode) });
      }
      const v = validateConfig(payload?.config ?? payload);
      if (!v.ok) return sendJson(res, 400, { code: "CONFIG_INVALID", errors: v.errors });
      const ok = await saveConfig(v.config);
      void appendLog("config-saved");
      return sendJson(res, ok ? 200 : 500, { config: v.config, safety: await safetyFor(v.config.enabled, v.config.safeMode) });
    } catch (e: any) { return sendBodyError(res, e); }
  };

  const probe = async (req: IncomingMessage, res: ServerResponse) => {
    const guard = guardRequest(req, ["GET"], 0);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    return sendJson(res, 200, { ok: true });
  };

  const asset = async (req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method || "GET").toUpperCase();
    const guard = guardRequest(req, ["GET", "POST", "DELETE"], ASSET_LIMITS.video);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const id = url.searchParams.get("id") || "";
      if (method === "GET") {
        const found = await openAsset(id);
        if (!found) return sendJson(res, 404, { code: "ASSET_NOT_FOUND" });
        return await serveWithRange(req, res, found);
      }
      if (method === "DELETE") { await deleteAsset(id); return sendJson(res, 200, { ok: true }); }
      // POST：JSON content-type 走 action（list/cleanup），其余为二进制上传
      const contentType = String(req.headers?.["content-type"] ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        let payload: any;
        try { payload = JSON.parse((await readBody(req, 256 * 1024)).toString("utf8") || "{}"); }
        catch { return sendJson(res, 400, { code: "BAD_JSON" }); }
        if (payload?.action === "list") {
          return sendJson(res, 200, { assets: await listAssets() });
        }
        if (payload?.action === "cleanup") {
          const loaded = await loadConfig();
          const safety = await safetyFor(loaded.config.enabled, loaded.config.safeMode);
          if (safety.mode === "safe") return sendJson(res, 403, { code: "SAFE_MODE" });
          let keepIds: string[];
          if (payload.keepIds === undefined) {
            // 未指定保留集：按当前配置引用推导（本地播放条目 + 背景音乐）
            keepIds = loaded.config.playlist.filter((i) => i.source === "local").map((i) => i.ref);
            if (loaded.config.audio.bgm.ref) keepIds.push(loaded.config.audio.bgm.ref);
          } else if (Array.isArray(payload.keepIds) && payload.keepIds.every((k: unknown) => typeof k === "string")) {
            keepIds = payload.keepIds.slice(0, 500);
          } else return sendJson(res, 400, { code: "BAD_KEEP_IDS" });
          const result = await cleanupOrphans(keepIds);
          void appendLog("asset-cleanup", { count: result.removed.length, bytes: result.removedBytes });
          return sendJson(res, 200, { ok: true, ...result });
        }
        return sendJson(res, 400, { code: "UNKNOWN_ACTION" });
      }
      const loaded = await loadConfig();
      const safety = await safetyFor(loaded.config.enabled, loaded.config.safeMode);
      if (safety.mode === "safe") return sendJson(res, 403, { code: "SAFE_MODE" }); // 安全模式禁素材写入
      const bytes = await readBody(req, ASSET_LIMITS.video);
      const saved = await saveAsset(bytes);
      if ("error" in saved) return sendJson(res, 400, { code: saved.error });
      void appendLog("asset-saved", { kind: saved.kind, count: saved.bytes });
      return sendJson(res, 200, { asset: saved });
    } catch (e: any) { return sendBodyError(res, e); }
  };

  const log = async (req: IncomingMessage, res: ServerResponse) => {
    const guard = guardRequest(req, ["GET", "POST"], 16 * 1024);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      if ((req.method || "GET").toUpperCase() === "GET") {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const n = Number(url.searchParams.get("n") ?? 50);
        return sendJson(res, 200, { entries: await readLogTail(Number.isFinite(n) ? n : 50) });
      }
      const payload = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8") || "{}");
      await appendLog(typeof payload.event === "string" ? payload.event : "client", payload.detail);
      return sendJson(res, 200, { ok: true });
    } catch { return sendJson(res, 200, { ok: true }); } // 日志永不报错阻塞
  };

  const diagnostics = async (req: IncomingMessage, res: ServerResponse) => {
    const guard = guardRequest(req, ["GET"], 0);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const logN = Number(url.searchParams.get("log") ?? 30);
      const loaded = await loadConfig();
      const cfg = loaded.config;
      const [safety, assets, usage, logTail] = await Promise.all([
        safetyFor(cfg.enabled, cfg.safeMode),
        listAssets(),
        networkCacheUsage(),
        readLogTail(Number.isFinite(logN) ? logN : 30),
      ]);
      const byKind: Record<string, number> = {};
      for (const a of assets) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
      // 脱敏：不含文字内容、素材引用、URL 全文与本地路径
      return sendJson(res, 200, {
        ok: true,
        config: {
          enabled: cfg.enabled, safeMode: cfg.safeMode, language: cfg.language,
          entryMode: cfg.entryMode, showSettingsEntry: cfg.showSettingsEntry,
          faviconSync: cfg.faviconSync, invalid: loaded.invalid, exists: loaded.exists,
          playlist: {
            total: cfg.playlist.length,
            local: cfg.playlist.filter((i) => i.source === "local").length,
            network: cfg.playlist.filter((i) => i.source === "network").length,
          },
          cache: { enabled: cfg.cache.enabled, maxBytes: cfg.cache.maxBytes },
        },
        safety,
        assets: { count: assets.length, bytes: assets.reduce((s, a) => s + a.bytes, 0), byKind },
        cache: { entries: usage.entries, bytes: usage.bytes, maxBytes: cfg.cache.maxBytes, enabled: cfg.cache.enabled },
        logTail,
        routes: routeStateOf(),
      });
    } catch { return sendJson(res, 500, { code: "DIAGNOSTICS_FAILED" }); }
  };

  const cache = async (req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method || "GET").toUpperCase();
    const guard = guardRequest(req, ["GET", "POST"], 16 * 1024);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      const loaded = await loadConfig();
      const cfg = loaded.config;
      const safety = await safetyFor(cfg.enabled, cfg.safeMode);
      if (method === "POST") {
        let payload: any;
        try { payload = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8") || "{}"); }
        catch { return sendJson(res, 400, { code: "BAD_JSON" }); }
        if (payload?.action === "clear") {
          // 清缓存是恢复类操作，安全模式下亦可执行
          const result = await clearNetworkCache();
          void appendLog("cache-cleared", { count: result.removed, bytes: result.bytes });
          return sendJson(res, 200, { ok: true, ...result, cache: await networkCacheUsage() });
        }
        if (payload?.action === "usage") {
          return sendJson(res, 200, { cache: { ...(await networkCacheUsage()), maxBytes: cfg.cache.maxBytes, enabled: cfg.cache.enabled } });
        }
        return sendJson(res, 400, { code: "UNKNOWN_ACTION" });
      }
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const target = url.searchParams.get("url") || "";
      if (!target) {
        return sendJson(res, 200, { cache: { ...(await networkCacheUsage()), maxBytes: cfg.cache.maxBytes, enabled: cfg.cache.enabled } });
      }
      // 安全模式整表忽略网络：不读缓存、不拉取、不写缓存
      if (safety.mode === "safe") return sendJson(res, 403, { code: "SAFE_MODE" });
      if (!isAllowedNetworkRef(target)) return sendJson(res, 400, { code: "NETWORK_REF_NOT_ALLOWED" });
      const cacheEnabled = cfg.cache.enabled && cfg.cache.maxBytes > 0;
      if (cacheEnabled) {
        const hit = await getCachedNetworkAsset(target);
        if (hit) return await serveWithRange(req, res, hit, { "X-Bootscreen-Cache": "hit" });
      }
      let fetched;
      try {
        fetched = await fetchNetworkAsset(target, fetchImpl);
      } catch (e: any) {
        void appendLog("cache-fetch-failed", { host: urlHostOnly(target), code: String(e?.message ?? "failed").slice(0, 48) });
        return sendJson(res, 502, { code: "NETWORK_FETCH_FAILED" });
      }
      if (cacheEnabled) {
        await putCachedNetworkAsset(target, fetched.bytes, { ext: fetched.ext, mime: fetched.mime },
          { maxBytes: cfg.cache.maxBytes, safeMode: false });
      }
      void appendLog("cache-fetch", { host: urlHostOnly(target), kind: fetched.kind, bytes: fetched.bytes.length });
      const bytes = fetched.bytes;
      return await serveWithRange(req, res, {
        mime: fetched.mime,
        size: bytes.length,
        readRange: async (start, end) => bytes.subarray(Math.max(0, start), Math.min(bytes.length, end + 1)),
      }, { "X-Bootscreen-Cache": cacheEnabled ? "miss" : "disabled" });
    } catch (e: any) { return sendBodyError(res, e); }
  };

  return { config, probe, asset, log, diagnostics, cache };
}

export interface RouteInstallResult { registered: boolean; reason?: string; dispose?: () => void }

export function installRoutes(ctx: any): RouteInstallResult {
  const server = resolveService(ctx, "webServer");
  if (!server || typeof server.register !== "function") return { registered: false, reason: "NO_WEB_SERVER" };
  const handlers = createHandlers();
  const disposers: Array<() => void> = [];
  try {
    for (const [key, handler] of Object.entries(handlers)) {
      const dispose = server.register({ kind: "exact", path: (PATHS as any)[key], handler });
      if (typeof dispose === "function") disposers.push(dispose);
    }
    return { registered: true, dispose: () => disposers.forEach((d) => { try { d(); } catch { /* ignore */ } }) };
  } catch {
    disposers.forEach((d) => { try { d(); } catch { /* ignore */ } });
    return { registered: false, reason: "REGISTER_FAILED" };
  }
}
