// client.test.ts — client 纯函数单测（注入候选/就绪分层/zip/脱敏/与门）
import { test } from "node:test";
import assert from "node:assert/strict";
import { isBottomLeft, pickUnambiguous, quadrantOf, reinjectCapped, scoreSettingsCandidate } from "../client/host-settings.ts";
import { candidateTier, inLowerHalf, rectVisible } from "../client/readiness-dom.ts";
import { buildStoreZip, crc32, formatBytes, sanitizeDiagnostics } from "../client/settings.ts";
import { bgmAudible, itemUrl, textPositionCss } from "../client/overlay.ts";
import { canopyIconSvg } from "../client/icon.ts";
import { defaultConfig } from "../core/config.ts";

test("官方设置候选：左下可见设置按钮高分，不可见/非按钮/文案不符淘汰", () => {
  const base = { text: "设置", ariaLabel: "", role: "", tag: "button",
    rect: { left: 10, top: 700, width: 90, height: 36 }, viewportWidth: 1200, viewportHeight: 800, visible: true };
  assert.ok(scoreSettingsCandidate(base) >= 80);
  assert.equal(scoreSettingsCandidate({ ...base, visible: false }), 0);
  assert.equal(scoreSettingsCandidate({ ...base, tag: "div" }), 0);
  assert.equal(scoreSettingsCandidate({ ...base, text: "新建会话" }), 0);
  assert.equal(quadrantOf(base.rect, 1200, 800), "bottom-left");
  assert.ok(isBottomLeft(base.rect, 1200, 800));
});

test("注入歧义宁可不注入；补注入限速", () => {
  assert.equal(pickUnambiguous([85, 80]), -1);
  assert.equal(pickUnambiguous([85, 40]), 0);
  assert.equal(pickUnambiguous([30]), -1);
  assert.ok(reinjectCapped(Array.from({ length: 20 }, () => 1000), 2000));
  assert.ok(!reinjectCapped([1000], 2000));
});

test("就绪分层：composer 优先，裸 textarea 末层且须下半屏", () => {
  assert.equal(candidateTier("[data-testid='composer']"), 0);
  assert.equal(candidateTier("textarea"), 4);
  assert.ok(candidateTier("[role='textbox']") < candidateTier("textarea"));
  assert.ok(rectVisible({ width: 10, height: 10, top: 0, left: 0 }));
  assert.ok(!rectVisible({ width: 0, height: 10, top: 0, left: 0 }));
  assert.ok(inLowerHalf({ width: 100, height: 40, top: 600, left: 0 }, 800));
  assert.ok(!inLowerHalf({ width: 100, height: 40, top: 60, left: 0 }, 800));
});

test("store-zip 与 crc32 标准值；formatBytes", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const zip = buildStoreZip([{ name: "a.txt", data: new TextEncoder().encode("hi") }]);
  assert.equal(String.fromCharCode(...zip.slice(0, 2)), "PK");
  assert.equal(formatBytes(0), "0 B");
  assert.match(formatBytes(2048), /KB/);
});

test("诊断脱敏：剥路径/URL/文字", () => {
  const out = JSON.stringify(sanitizeDiagnostics({
    config: { text: { content: "秘密文字" } },
    path: "/Users/someone/.dsh/bootscreen.json",
    url: "https://example.com/secret.mp4",
    safety: { mode: "enabled" },
  }));
  assert.ok(!out.includes("秘密文字"));
  assert.ok(!out.includes("/Users/"));
  assert.ok(!out.includes("secret.mp4"));
});

test("overlay 纯函数：地址分流、BGM 与门默认静音、文字位置", () => {
  assert.match(itemUrl({ id: "a", kind: "video", source: "local", ref: "asset-1", durationMs: 1, muted: true }), /\/bootscreen\/asset/);
  assert.match(itemUrl({ id: "b", kind: "video", source: "network", ref: "https://x.example/v.mp4", durationMs: 1, muted: true }), /\/bootscreen\/cache\?url=/);
  const cfg = defaultConfig();
  assert.equal(bgmAudible(cfg, false), false);
  cfg.audio.bgm = { enabled: true, ref: "asset-2", volume: 0.5 };
  assert.equal(bgmAudible(cfg, false), true);
  assert.equal(bgmAudible(cfg, true), false);
  assert.match(textPositionCss("top-center"), /top:/);
});

test("天幕图标两版导出", () => {
  assert.match(canopyIconSvg(24, "mono"), /currentColor/);
  assert.match(canopyIconSvg(64, "color"), /#0a84ff/);
});
