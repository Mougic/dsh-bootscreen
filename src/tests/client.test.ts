// client.test.ts — client 纯函数单测（注入候选/就绪分层/zip/脱敏/与门）
import { test } from "node:test";
import assert from "node:assert/strict";
import { isBottomLeft, pickUnambiguous, quadrantOf, reinjectCapped, scoreSettingsCandidate } from "../client/host-settings.ts";
import { candidateTier, inLowerHalf, rectVisible } from "../client/readiness-dom.ts";
import { buildStoreZip, crc32, formatBytes, sanitizeDiagnostics } from "../client/settings.ts";
import { bgmAudible, itemUrl, mediaObjectFit, textPositionCss } from "../client/overlay.ts";
import { hostCorrection, snapshotShowDecision } from "../client/index.ts";
import { TEXT_POSITIONS } from "../core/config.ts";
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

test("文字位置九宫格 9 种与 config 一致；填充方式映射", () => {
  assert.equal(TEXT_POSITIONS.length, 9);
  const css = TEXT_POSITIONS.map((pos) => textPositionCss(pos));
  assert.equal(new Set(css).size, 9, "9 种位置 CSS 互不相同");
  assert.match(textPositionCss("top-left"), /left:24px;top:/);
  assert.match(textPositionCss("top-right"), /right:24px;top:/);
  assert.match(textPositionCss("bottom-right"), /right:24px;bottom:/);
  assert.equal(mediaObjectFit("cover"), "cover");
  assert.equal(mediaObjectFit("contain"), "contain");
  assert.equal(mediaObjectFit("blur"), "contain");
  assert.equal(mediaObjectFit("bogus"), "cover");
});

test("A1 快照先展示决策与 host 修正矩阵", () => {
  const snap = (over: any = {}) => ({
    config: { ...defaultConfig(), ...(over.config ?? {}) },
    safetyMode: over.safetyMode ?? "enabled",
    invalid: over.invalid ?? false,
  });
  // 快照可用立即展示；安全快照带 safeMode
  assert.deepEqual(snapshotShowDecision(snap(), false, false), { show: true, safeMode: false, reason: "snapshot" });
  assert.equal(snapshotShowDecision(snap({ safetyMode: "safe" }), false, false).safeMode, true);
  assert.equal(snapshotShowDecision(snap(), false, true).safeMode, true); // 自动安全
  // 损坏/无快照/禁用/失效不抢跑
  assert.equal(snapshotShowDecision(null, true, false).show, false);
  assert.equal(snapshotShowDecision(null, false, false).show, false);
  assert.equal(snapshotShowDecision(snap({ safetyMode: "disabled" }), false, false).show, false);
  assert.equal(snapshotShowDecision(snap({ config: { enabled: false } }), false, false).show, false);
  assert.equal(snapshotShowDecision(snap({ invalid: true }), false, false).show, false);
  // host 修正：禁用撤层、安全升级撤层、未展示补展示、其余保持
  assert.equal(hostCorrection({ safeMode: false }, snap({ safetyMode: "disabled" })), "terminate-disabled");
  assert.equal(hostCorrection({ safeMode: false }, snap({ invalid: true })), "terminate-disabled");
  assert.equal(hostCorrection({ safeMode: false }, snap({ safetyMode: "safe" })), "terminate-safe-escalation");
  assert.equal(hostCorrection({ safeMode: true }, snap({ safetyMode: "safe" })), "keep");
  assert.equal(hostCorrection({ safeMode: false }, snap()), "keep");
  assert.equal(hostCorrection(null, snap()), "show-now");
  assert.equal(hostCorrection(null, snap({ safetyMode: "disabled" })), "stay-hidden");
  // 属性：host 禁用时永不 show-now/keep
  for (const shown of [null, { safeMode: true }, { safeMode: false }]) {
    for (const bad of [snap({ safetyMode: "disabled" }), snap({ invalid: true }), snap({ config: { enabled: false } })]) {
      assert.ok(["terminate-disabled", "stay-hidden"].includes(hostCorrection(shown, bad)));
    }
  }
});
