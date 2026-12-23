import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// 存储目录隔离到临时目录（须在 import store 前设置）
process.env.DSH_BOOTSCREEN_HOME = mkdtempSync(path.join(tmpdir(), "bootscreen-test-"));
const { isLoopbackAddress, isLoopbackHostHeader, isLoopbackOrigin, guardRequest } = await import("../host/http-guard.ts");
const store = await import("../host/store.ts");
const { loadConfig, saveConfig, saveAsset, readAsset } = store;
const { defaultConfig } = await import("../core/config.ts");
const { apply, routeRetryDelay, getRouteState, ROUTE_RETRY_MAX_MS } = await import("../host/index.ts");
const { createHandlers, PATHS } = await import("../host/routes.ts");

// 最小 req/res 替身（loopback 头 + 可迭代 body）
function mockReq(over: any = {}) {
  const body: Buffer | undefined = over.body;
  const req: any = {
    method: over.method ?? "GET",
    url: over.url ?? "/",
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "127.0.0.1", ...(over.headers ?? {}) },
    async *[Symbol.asyncIterator]() { if (body && body.length) yield body; },
  };
  return req;
}
function mockRes() {
  const res: any = {
    statusCode: 0, headers: {} as Record<string, string>, chunks: [] as Buffer[],
    writableEnded: false, destroyed: false, headersSent: false,
    setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = String(v); },
    write(chunk: Buffer) { this.chunks.push(Buffer.from(chunk)); return true; },
    end(chunk?: Buffer) { if (chunk) this.chunks.push(Buffer.from(chunk)); this.writableEnded = true; },
  };
  Object.defineProperty(res, "body", { get() { return Buffer.concat(this.chunks); } });
  Object.defineProperty(res, "json", { get() { return JSON.parse(this.body.toString("utf8")); } });
  return res;
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);

test("loopback 守卫：严格 127/8，拒 127.evil.com 与内网", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.2"), false);
  assert.equal(isLoopbackHostHeader("127.0.0.1:8080"), true);
  assert.equal(isLoopbackHostHeader("127.evil.com"), false);
  assert.equal(isLoopbackHostHeader("localhost:3000"), true);
  assert.equal(isLoopbackOrigin("http://127.0.0.1:3000"), true);
  assert.equal(isLoopbackOrigin("https://evil.example.com"), false);
  assert.equal(isLoopbackOrigin(undefined), true);
});

test("guardRequest：方法/来源/body 上限", () => {
  const req = (over: any) => ({ method: "GET", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1" }, ...over });
  assert.equal(guardRequest(req({}), ["GET"], 0), null);
  assert.equal(guardRequest(req({ method: "POST" }), ["GET"], 0)?.status, 405);
  assert.equal(guardRequest(req({ socket: { remoteAddress: "10.0.0.1" } }), ["GET"], 0)?.status, 403);
  assert.equal(guardRequest(req({ headers: { host: "127.0.0.1", "content-length": "9999" } }), ["GET"], 100)?.status, 413);
});

test("配置存取往返；素材嗅探存取；伪装文件拒绝", async () => {
  const cfg = defaultConfig(); cfg.text.content = "测试";
  assert.equal(await saveConfig(cfg), true);
  const loaded = await loadConfig();
  assert.equal(loaded.invalid, false); assert.equal(loaded.config.text.content, "测试");

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
  const saved: any = await saveAsset(png);
  assert.ok(saved.id); assert.equal(saved.kind, "image");
  const back = await readAsset(saved.id);
  assert.equal(back?.mime, "image/png");
  assert.equal(await readAsset("../../etc/passwd"), null);
  const bad: any = await saveAsset(Buffer.from("<html>not media</html>"));
  assert.equal(bad.error, "UNSUPPORTED_TYPE");
});

test("host apply 同步返回不阻塞；无 webServer 安静降级；重试退避封顶", () => {
  const t0 = Date.now();
  const out = apply({ effect: () => {} });
  assert.ok(Date.now() - t0 < 100, "apply 必须同步快速返回");
  assert.equal(out.routesRegistered, false);
  assert.equal(routeRetryDelay(0), 500);
  assert.equal(routeRetryDelay(99), 15000);
});

test("audio 素材放行：saveAsset 与上传路由均接受 mp3", async () => {
  await saveConfig(defaultConfig());
  const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);
  const saved: any = await saveAsset(mp3);
  assert.equal(saved.kind, "audio"); assert.equal(saved.ext, "mp3");
  const back = await readAsset(saved.id);
  assert.equal(back?.mime, "audio/mpeg"); assert.equal(back?.size, mp3.length);
  const slice = await readAsset(saved.id, { start: 0, end: 2 });
  assert.equal(slice?.slice?.toString("utf8"), "ID3");

  const handlers = createHandlers();
  const res = mockRes();
  await handlers.asset(mockReq({ method: "POST", url: PATHS.asset, body: mp3, headers: { "content-type": "audio/mpeg" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.asset.kind, "audio");
});

test("asset GET Range：206/Content-Range/Accept-Ranges 与 416", async () => {
  const saved: any = await saveAsset(PNG);
  const handlers = createHandlers();
  const get = async (range?: string) => {
    const res = mockRes();
    await handlers.asset(mockReq({
      url: `${PATHS.asset}?id=${saved.id}`,
      headers: range ? { range } : {},
    }), res);
    return res;
  };
  const full = await get();
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers["accept-ranges"], "bytes");
  assert.equal(full.body.length, PNG.length);

  const part = await get("bytes=0-3");
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers["content-range"], `bytes 0-3/${PNG.length}`);
  assert.equal(part.headers["content-length"], "4");
  assert.deepEqual([...part.body], [0x89, 0x50, 0x4e, 0x47]);

  const suffix = await get("bytes=-4");
  assert.equal(suffix.statusCode, 206);
  assert.deepEqual([...suffix.body], [1, 2, 3, 4]);

  const bad = await get(`bytes=${PNG.length + 10}-`);
  assert.equal(bad.statusCode, 416);
  assert.equal(bad.headers["content-range"], `bytes */${PNG.length}`);
  assert.equal(bad.json.code, "RANGE_NOT_SATISFIABLE");
});

test("素材 list/cleanup：JSON action 与二进制上传区分，孤儿清理保留引用", async () => {
  await saveConfig(defaultConfig());
  const keep: any = await saveAsset(PNG);
  const orphan: any = await saveAsset(Buffer.concat([PNG, Buffer.from([9])]));
  const handlers = createHandlers();
  const postJson = async (payload: any) => {
    const res = mockRes();
    await handlers.asset(mockReq({
      method: "POST", url: PATHS.asset,
      body: Buffer.from(JSON.stringify(payload)),
      headers: { "content-type": "application/json" },
    }), res);
    return res;
  };
  const list = await postJson({ action: "list" });
  assert.equal(list.statusCode, 200);
  const ids = list.json.assets.map((a: any) => a.id);
  assert.ok(ids.includes(keep.id) && ids.includes(orphan.id));
  const entry = list.json.assets.find((a: any) => a.id === keep.id);
  assert.equal(entry.kind, "image"); assert.equal(entry.bytes, PNG.length);

  const cleaned = await postJson({ action: "cleanup", keepIds: [keep.id] });
  assert.equal(cleaned.statusCode, 200);
  assert.ok(cleaned.json.removed.includes(orphan.id));
  assert.equal(await readAsset(orphan.id), null);
  assert.ok(await readAsset(keep.id));

  assert.equal((await postJson({ action: "nope" })).statusCode, 400);
});

test("日志尾部：readLogTail 脱敏且只取尾部", async () => {
  await store.appendLog("diag-probe", { reason: "ready", path: "/secret/file.mp4", shownMs: 42 });
  await store.appendLog("diag-probe-2", { host: "cdn.example.com", count: 3 });
  const tail = await store.readLogTail(2);
  assert.equal(tail.length, 2);
  assert.equal(tail[1].event, "diag-probe-2");
  assert.equal(tail[1].detail?.host, "cdn.example.com");
  const all = JSON.stringify(await store.readLogTail(50));
  assert.ok(!all.includes("secret"), "路径不得出现在日志尾部");
});

test("网络缓存存储：put/get/usage/LRU 淘汰删文件/安全模式禁写/clear", async () => {
  await store.clearNetworkCache();
  const urlA = "https://cdn.example.com/a.mp4?token=should-not-persist";
  const put = await store.putCachedNetworkAsset(urlA, Buffer.alloc(60, 1),
    { ext: "mp4", mime: "video/mp4" }, { maxBytes: 100 });
  assert.ok(put); assert.equal(put?.host, "cdn.example.com");
  const hit = await store.getCachedNetworkAsset(urlA);
  assert.equal(hit?.size, 60);
  assert.equal((await hit?.readRange(0, 3))?.length, 4);
  assert.deepEqual(await store.networkCacheUsage(), { entries: 1, bytes: 60 });
  // 索引不存 URL 全文/token
  const indexText = JSON.stringify(await store.listCacheEntries());
  assert.ok(!indexText.includes("should-not-persist") && !indexText.includes("token"));
  // 安全模式禁写、maxBytes=0 不缓存
  assert.equal(await store.putCachedNetworkAsset("https://cdn.example.com/b.mp4", Buffer.alloc(10),
    { ext: "mp4", mime: "video/mp4" }, { maxBytes: 100, safeMode: true }), null);
  assert.equal(await store.putCachedNetworkAsset("https://cdn.example.com/b.mp4", Buffer.alloc(10),
    { ext: "mp4", mime: "video/mp4" }, { maxBytes: 0 }), null);
  // LRU：再写 60 字节超 100 上限，淘汰最旧的 A
  await store.putCachedNetworkAsset("https://cdn.example.com/c.mp4", Buffer.alloc(60, 2),
    { ext: "mp4", mime: "video/mp4" }, { maxBytes: 100 });
  assert.equal(await store.getCachedNetworkAsset(urlA), null);
  assert.deepEqual(await store.networkCacheUsage(), { entries: 1, bytes: 60 });
  const cleared = await store.clearNetworkCache();
  assert.equal(cleared.removed, 1);
  assert.deepEqual(await store.networkCacheUsage(), { entries: 0, bytes: 0 });
});

test("cache 路由：未命中 fetch 后写缓存、命中直出、失败 502、内网拒绝", async () => {
  await saveConfig(defaultConfig());
  await store.clearNetworkCache();
  let fetches = 0;
  const fetchImpl = (async () => {
    fetches += 1;
    return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
  }) as any;
  const handlers = createHandlers({ fetchImpl });
  const target = encodeURIComponent("https://cdn.example.com/pic.png");
  const first = mockRes();
  await handlers.cache(mockReq({ url: `${PATHS.cache}?url=${target}` }), first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers["x-bootscreen-cache"], "miss");
  assert.equal(first.body.length, PNG.length);
  const second = mockRes();
  await handlers.cache(mockReq({ url: `${PATHS.cache}?url=${target}` }), second);
  assert.equal(second.headers["x-bootscreen-cache"], "hit");
  assert.equal(fetches, 1, "命中不再拉取");

  const failing = createHandlers({ fetchImpl: (async () => { throw new Error("boom"); }) as any });
  const failRes = mockRes();
  await failing.cache(mockReq({ url: `${PATHS.cache}?url=${encodeURIComponent("https://cdn.example.com/x.mp4")}` }), failRes);
  assert.equal(failRes.statusCode, 502);
  assert.equal(failRes.json.code, "NETWORK_FETCH_FAILED");

  const internal = mockRes();
  await handlers.cache(mockReq({ url: `${PATHS.cache}?url=${encodeURIComponent("https://192.168.1.1/x.mp4")}` }), internal);
  assert.equal(internal.statusCode, 400);
  assert.equal(internal.json.code, "NETWORK_REF_NOT_ALLOWED");

  const clearRes = mockRes();
  await handlers.cache(mockReq({
    method: "POST", url: PATHS.cache,
    body: Buffer.from(JSON.stringify({ action: "clear" })),
    headers: { "content-type": "application/json" },
  }), clearRes);
  assert.equal(clearRes.statusCode, 200);
  assert.equal(clearRes.json.cache.entries, 0);
});

test("cache 路由安全模式：GET 返回 403 SAFE_MODE 且不拉取", async () => {
  const cfg = defaultConfig(); cfg.safeMode = true;
  await saveConfig(cfg);
  let fetches = 0;
  const handlers = createHandlers({ fetchImpl: (async () => { fetches += 1; return new Response(PNG); }) as any });
  const res = mockRes();
  await handlers.cache(mockReq({ url: `${PATHS.cache}?url=${encodeURIComponent("https://cdn.example.com/pic.png")}` }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.json.code, "SAFE_MODE");
  assert.equal(fetches, 0);
  await saveConfig(defaultConfig()); // 复位，避免影响后续用例
});

test("diagnostics 路由：config/safety/素材数/缓存占用/日志尾部/路由状态且脱敏", async () => {
  const cfg = defaultConfig();
  cfg.text.content = "不应出现在诊断里的文字";
  cfg.playlist = [
    { id: "n1", kind: "video", source: "network", ref: "https://cdn.example.com/secret-name.mp4", durationMs: 4000, muted: true },
  ];
  await saveConfig(cfg);
  const handlers = createHandlers();
  const res = mockRes();
  await handlers.diagnostics(mockReq({ url: `${PATHS.diagnostics}?log=5` }), res);
  assert.equal(res.statusCode, 200);
  const d = res.json;
  assert.equal(d.config.language, "zh-CN");
  assert.equal(d.config.entryMode, "auto");
  assert.deepEqual(d.config.playlist, { total: 1, local: 0, network: 1 });
  assert.ok(d.safety.mode);
  assert.ok(typeof d.assets.count === "number" && d.assets.byKind);
  assert.ok(typeof d.cache.bytes === "number" && d.cache.maxBytes > 0);
  assert.ok(Array.isArray(d.logTail) && d.logTail.length <= 5);
  assert.ok("routesRegistered" in d.routes && "attempts" in d.routes);
  const text = JSON.stringify(d);
  assert.ok(!text.includes("不应出现在诊断") && !text.includes("secret-name"), "诊断不得含文字内容与 URL 全文");
  await saveConfig(defaultConfig());
});

test("路由重试总时长上限：到限停并暴露状态", async () => {
  assert.equal(ROUTE_RETRY_MAX_MS, 10 * 60 * 1000);
  const out = apply({ effect: () => {} }, { maxRetryMs: 0 });
  assert.equal(out.routesRegistered, false);
  assert.equal(out.reason, "ROUTE_RETRY_TIMEOUT");
  const state = getRouteState();
  assert.equal(state.stopped, true);
  assert.equal(state.retrying, false);
  assert.ok(state.attempts >= 1);
});
