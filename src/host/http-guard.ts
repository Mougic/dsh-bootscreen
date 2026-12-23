// http-guard.ts — 本地路由安全闸门：仅 loopback、校验 Host/Origin、body 上限、固定错误码、no-store
import type { IncomingMessage, ServerResponse } from "node:http";

export interface Guard { status: number; code: string }

export function isLoopbackIpv4(name: string): boolean {
  const parts = name.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}
export function isLoopbackAddress(addr?: string | null): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/i, "").toLowerCase();
  return a === "::1" || isLoopbackIpv4(a);
}
export function isLoopbackHostHeader(host?: string | null): boolean {
  if (!host || /\s/.test(host)) return false;
  let name = host.toLowerCase();
  if (name.startsWith("[")) {
    const close = name.indexOf("]");
    if (close < 0) return false;
    const rest = name.slice(close + 1);
    if (rest !== "" && !/^:\d{1,5}$/.test(rest)) return false;
    return name.slice(1, close) === "::1";
  }
  const m = /^(.*):(\d{1,5})$/.exec(name);
  if (m) name = m[1];
  else if (name.includes(":")) return name === "::1";
  return name === "localhost" || isLoopbackIpv4(name);
}
export function isLoopbackOrigin(origin?: string | null): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHostHeader(u.host);
  } catch { return false; }
}
export function guardRequest(req: IncomingMessage, methods: string[], maxBody: number): Guard | null {
  if (!methods.includes((req.method || "").toUpperCase())) return { status: 405, code: "METHOD_NOT_ALLOWED" };
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return { status: 403, code: "FORBIDDEN" };
  if (!isLoopbackHostHeader(req.headers?.host)) return { status: 403, code: "FORBIDDEN" };
  if (!isLoopbackOrigin(req.headers?.origin)) return { status: 403, code: "FORBIDDEN" };
  const len = Number(req.headers?.["content-length"] ?? 0);
  if (Number.isFinite(len) && len > maxBody) return { status: 413, code: "BODY_TOO_LARGE" };
  return null;
}
export async function readBody(req: IncomingMessage, maxBody: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > maxBody) { const e: any = new Error("BODY_TOO_LARGE"); e.code = "TOO_LARGE"; throw e; }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  try {
    if ((res as any).writableEnded || (res as any).headersSent) return;
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(body));
  } catch { /* 客户端断开忽略 */ }
}
export function sendBodyError(res: ServerResponse, error: any): void {
  const tooLarge = error && error.code === "TOO_LARGE";
  sendJson(res, tooLarge ? 413 : 400, { code: tooLarge ? "BODY_TOO_LARGE" : "BAD_REQUEST" });
}
