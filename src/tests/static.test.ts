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

test("版本与插件声明一致：package/cordis 均为 dsh-bootscreen v0.1.0", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.name, "dsh-bootscreen"); assert.equal(pkg.version, "0.1.0");
  const patch = readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
  assert.ok(patch.includes("id: dsh-bootscreen") && patch.includes("name: dsh-bootscreen"));
});
