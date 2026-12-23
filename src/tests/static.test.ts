import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
function sources(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : e.name.endsWith(".ts") ? readFileSync(p, "utf8") : "";
  }).join("\n");
}

test("无广告/营销/统计上报/强制联网：源码无外链请求与上报 API", () => {
  const src = sources(path.join(root, "src/client")) + sources(path.join(root, "src/host"));
  for (const banned of ["sendBeacon", "google-analytics", "gtag(", "mixpanel", "segment.io", "sentry.io", "@sentry"]) {
    assert.ok(!src.toLowerCase().includes(banned.toLowerCase()), `不应包含 ${banned}`);
  }
  // client fetch 只允许相对路径 /bootscreen/*
  const fetches = [...src.matchAll(/fetch\(\s*["'`]([^"'`]+)/g)].map((m) => m[1]);
  for (const f of fetches) assert.ok(f.startsWith("/bootscreen/"), `非本地 fetch: ${f}`);
});

test("版本与插件声明一致：package/cordis 均为 dsh-bootscreen v0.2.0", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.name, "dsh-bootscreen"); assert.equal(pkg.version, "0.2.0");
  const patch = readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
  assert.ok(patch.includes("id: dsh-bootscreen") && patch.includes("name: dsh-bootscreen"));
});

test("host 新路由与能力落点：diagnostics/cache/Range/audio，无 AUDIO_P1 死路径", () => {
  const host = sources(path.join(root, "src/host"));
  for (const marker of ["/bootscreen/diagnostics", "/bootscreen/cache", "Accept-Ranges",
    "Content-Range", "SAFE_MODE", "NETWORK_FETCH_FAILED"]) {
    assert.ok(host.includes(marker), `host 应含 ${marker}`);
  }
  assert.ok(!host.includes("AUDIO_P1"), "audio 已放行，不应保留 AUDIO_P1 拒绝");
  // 网络拉取只允许变量目标（逐跳 https/内网校验），不允许写死外链 fetch
  assert.ok(!/fetch\(\s*["'`]https?:/.test(host), "host 不应写死外链 fetch");
});
