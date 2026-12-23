// routes.ts — 本地路由：config / probe / asset / log（loopback 守卫）
// 禁用时仍注册 config/probe（client 需获知禁用决定，且设置页要能重新启用）；
// 这是对架构「禁用不注册」的保守修正：不注册则 client 无法区分禁用与宿主未就绪。
import type { IncomingMessage, ServerResponse } from "node:http";
import { defaultConfig, importConfig, validateConfig } from "../core/config.ts";
import { parseSafety } from "../core/safety.ts";
import { ASSET_LIMITS } from "../core/assets.ts";
import { guardRequest, readBody, sendBodyError, sendJson } from "./http-guard.ts";
import { appendLog, deleteAsset, loadConfig, readAsset, saveAsset, saveConfig } from "./store.ts";

export const PATHS = {
  config: "/bootscreen/config",
  probe: "/bootscreen/probe",
  asset: "/bootscreen/asset",
  log: "/bootscreen/log",
} as const;

export function resolveService(ctx: any, name: string): any {
  if (!ctx) return null;
  try { if (typeof ctx.get === "function") { const s = ctx.get(name); if (s) return s; } } catch { /* ignore */ }
  try { if (ctx[name]) return ctx[name]; } catch { /* ignore */ }
  return null;
}

async function safetyFor(configEnabled: boolean, configSafe: boolean) {
  // P0：env + config；argv 层待 CLI 容忍度真机验证后启用（P2）
  return parseSafety({ env: process.env, config: { enabled: configEnabled, safeMode: configSafe } });
}

export function createHandlers() {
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
        const found = await readAsset(id);
        if (!found) return sendJson(res, 404, { code: "ASSET_NOT_FOUND" });
        res.statusCode = 200;
        res.setHeader("Content-Type", found.mime);
        res.setHeader("Cache-Control", "no-store");
        return res.end(found.bytes);
      }
      if (method === "DELETE") { await deleteAsset(id); return sendJson(res, 200, { ok: true }); }
      const loaded = await loadConfig();
      const safety = await safetyFor(loaded.config.enabled, loaded.config.safeMode);
      if (safety.mode === "safe") return sendJson(res, 403, { code: "SAFE_MODE" }); // 安全模式禁缓存/素材写入
      const bytes = await readBody(req, ASSET_LIMITS.video);
      const saved = await saveAsset(bytes);
      if ("error" in saved) return sendJson(res, 400, { code: saved.error });
      void appendLog("asset-saved", { kind: saved.kind, count: saved.bytes });
      return sendJson(res, 200, { asset: saved });
    } catch (e: any) { return sendBodyError(res, e); }
  };

  const log = async (req: IncomingMessage, res: ServerResponse) => {
    const guard = guardRequest(req, ["POST"], 16 * 1024);
    if (guard) return sendJson(res, guard.status, { code: guard.code });
    try {
      const payload = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8") || "{}");
      await appendLog(typeof payload.event === "string" ? payload.event : "client", payload.detail);
      return sendJson(res, 200, { ok: true });
    } catch { return sendJson(res, 200, { ok: true }); } // 日志永不报错阻塞
  };

  return { config, probe, asset, log };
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
