import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// 存储目录隔离到临时目录（须在 import store 前设置）
process.env.DSH_BOOTSCREEN_HOME = mkdtempSync(path.join(tmpdir(), "bootscreen-test-"));
const { isLoopbackAddress, isLoopbackHostHeader, isLoopbackOrigin, guardRequest } = await import("../host/http-guard.ts");
const { loadConfig, saveConfig, saveAsset, readAsset } = await import("../host/store.ts");
const { defaultConfig } = await import("../core/config.ts");
const { apply, routeRetryDelay } = await import("../host/index.ts");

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
