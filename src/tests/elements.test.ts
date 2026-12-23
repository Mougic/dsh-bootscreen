// elements.test.ts — v2 元素模型：迁移属性/钳制/裁剪校验/默认悬浮关/与门/往返
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultConfig, deriveLegacyFromElements, exportConfig, importConfig, isElementAudible,
  isValidTrim, makeMediaElement, makeTextElement, normalizeColor, validateConfig,
  type BootElement,
} from "../core/config.ts";
import { playableElements, reachedTrimEnd, trimWindowMs } from "../client/overlay.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
function rng(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }

test("默认悬浮关 + 默认元素静音：entryMode never、声音元素默认关/音量0", () => {
  const d = defaultConfig();
  assert.equal(d.schemaVersion, 3);
  assert.equal(d.entryMode, "never");
  assert.equal(d.showSettingsEntry, false);
  assert.equal(d.elements.length, 1);
  assert.equal(d.elements[0].kind, "text");
  for (const e of d.elements) { assert.equal(e.soundEnabled, false); assert.equal(e.volume, 0); }
  // 无配置输入（旧空配置）同样默认关
  assert.equal(validateConfig({}).config.entryMode, "never");
  assert.equal(validateConfig({ schemaVersion: 1 }).config.entryMode, "never");
});

test("v1 迁移：播放列表→sequence 元素、文字→text 元素、BGM→audio 元素，语义保留", () => {
  const v = validateConfig({
    schemaVersion: 1, entryMode: "auto",
    playlist: [
      { id: "a", kind: "video", source: "local", ref: "asset-a", durationMs: 6000, muted: false },
      { id: "b", kind: "image", source: "network", ref: "https://cdn.example.com/b.gif", durationMs: 3000, muted: true, animated: true },
    ],
    text: { content: "你好", position: "top-left", fontSize: 20, opacity: 0.5, align: "left" },
    audio: { volume: 0.6, videoSound: true, bgm: { enabled: true, ref: "asset-bgm", volume: 0.3 } },
    display: { fit: "contain", progressLine: false },
  });
  assert.equal(v.ok, true, v.errors.join(","));
  const c = v.config;
  assert.equal(c.schemaVersion, 3);
  assert.equal(c.entryMode, "never"); // 旧默认 auto 迁移为关
  const kinds = c.elements.map((e) => e.kind);
  assert.deepEqual(kinds, ["video", "animated", "audio", "text"]);
  const [video, anim, audio, text] = c.elements;
  assert.equal(video.playback, "sequence"); assert.equal(video.soundEnabled, true);
  assert.equal(video.w, 100); assert.equal(video.fit, "contain");
  assert.equal(anim.playback, "sequence"); assert.equal(anim.soundEnabled, false);
  assert.equal(audio.soundEnabled, true); assert.equal(audio.volume, 0.3);
  assert.equal(text.content, "你好"); assert.equal(text.x, 18); assert.equal(text.y, 12);
  // 兼容字段派生回写
  assert.equal(c.playlist.length, 2); assert.equal(c.playlist[1].animated, true);
  assert.equal(c.text.content, "你好"); assert.equal(c.audio.bgm.ref, "asset-bgm");
  assert.equal(c.display.progressLine, false);
});

test("迁移属性：随机 v1 配置迁移后元素合法、静音默认不破、往返稳定", () => {
  const rand = rng(7);
  for (let run = 0; run < 200; run++) {
    const n = Math.floor(rand() * 5);
    const playlist = Array.from({ length: n }, (_, i) => ({
      id: `i${i}`, kind: rand() < 0.5 ? "video" : "image", source: "local",
      ref: `asset-${i}`, durationMs: 500 + Math.floor(rand() * 10000),
      muted: rand() < 0.7, animated: rand() < 0.3,
    }));
    const input = {
      schemaVersion: 1, playlist,
      text: { content: `t${run}`, position: "center", fontSize: 10 + rand() * 50, opacity: rand(), align: "center" },
      audio: { volume: rand(), videoSound: rand() < 0.5, bgm: { enabled: rand() < 0.5, ref: rand() < 0.5 ? "bgm-1" : null, volume: rand() } },
    };
    const v = validateConfig(input);
    assert.equal(v.ok, true, v.errors.join(","));
    const c = v.config;
    assert.ok(c.elements.length >= 1 && c.elements.length <= 100);
    for (const e of c.elements) {
      assert.ok(e.x >= 0 && e.x <= 100 && e.y >= 0 && e.y <= 100);
      assert.ok(e.w >= 2 && e.w <= 100 && e.h >= 2 && e.h <= 100);
      assert.ok(e.rotation >= -180 && e.rotation <= 180);
      assert.ok(e.opacity >= 0 && e.opacity <= 1);
      assert.ok(isValidTrim(e.trimStartMs, e.trimEndMs));
      if (e.kind === "text" || e.kind === "image" || e.kind === "animated") {
        assert.equal(e.soundEnabled, false); assert.equal(e.volume, 0);
      }
    }
    // 导出 v3 再导入：元素不漂移（幂等）
    const back = importConfig(exportConfig(c));
    assert.equal(back.ok, true);
    assert.deepEqual(back.config.elements, c.elements);
  }
});

test("元素钳制属性：随机越界数值全部钳回合法域，id 去重，总上限 100", () => {
  const rand = rng(99);
  const elements = Array.from({ length: 120 }, (_, i) => ({
    id: "dup", kind: "text", content: "x",
    x: (rand() - 0.5) * 400, y: (rand() - 0.5) * 400,
    w: rand() * 300 - 50, h: rand() * 300 - 50,
    rotation: (rand() - 0.5) * 1440, opacity: rand() * 3 - 1,
    fontSize: rand() * 100, color: "#ABC", align: "center",
    trimStartMs: -rand() * 1000, trimEndMs: null, soundEnabled: true, volume: rand() * 2,
  }));
  const v = validateConfig({ schemaVersion: 2, elements });
  assert.equal(v.ok, true, v.errors.join(","));
  assert.equal(v.config.elements.length, 100);
  assert.equal(new Set(v.config.elements.map((e) => e.id)).size, 100);
  for (const e of v.config.elements) {
    assert.ok(e.x >= 0 && e.x <= 100 && e.y >= 0 && e.y <= 100);
    assert.ok(e.w >= 2 && e.w <= 100 && e.h >= 2 && e.h <= 100);
    assert.ok(Math.abs(e.rotation) <= 180 && e.opacity >= 0 && e.opacity <= 1);
    assert.equal(e.color, "#aabbcc");
    assert.equal(e.soundEnabled, false); // 文字元素强制静音
    assert.ok(e.trimStartMs >= 0);
  }
});

test("裁剪起止校验：终点≤起点拒绝导入，合法区间保留，窗口时长恒正", () => {
  const base = makeMediaElement("video", "local", "asset-v", { playback: "always" });
  const bad = validateConfig({ schemaVersion: 2, elements: [{ ...base, trimStartMs: 5000, trimEndMs: 5000 }] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("trim:invalid-range")));
  const bad2 = validateConfig({ schemaVersion: 2, elements: [{ ...base, trimStartMs: 5000, trimEndMs: 1000 }] });
  assert.equal(bad2.ok, false);
  const good = validateConfig({ schemaVersion: 2, elements: [{ ...base, trimStartMs: 2000, trimEndMs: 8000 }] });
  assert.equal(good.ok, true);
  assert.equal(trimWindowMs(good.config.elements[0]), 6000);
  assert.equal(trimWindowMs({ trimStartMs: 2000, trimEndMs: null }, 10000), 8000);
  assert.ok(trimWindowMs({ trimStartMs: 9000, trimEndMs: null }, 1000) > 0);
  assert.equal(reachedTrimEnd({ trimEndMs: 8000 }, 7999), false);
  assert.equal(reachedTrimEnd({ trimEndMs: 8000 }, 8000), true);
  assert.equal(reachedTrimEnd({ trimEndMs: null }, 999999), false);
  assert.equal(isValidTrim(0, null), true);
  assert.equal(isValidTrim(-1, null), false);
});

test("元素音频与门：默认关，任一关即静音，安全模式强制静音", () => {
  const cfg = defaultConfig();
  const audio = makeMediaElement("audio", "local", "bgm-1");
  assert.equal(isElementAudible(cfg, audio), false); // 默认关+音量0
  audio.soundEnabled = true; audio.volume = 0.5;
  assert.equal(isElementAudible(cfg, audio), true);
  assert.equal(isElementAudible(cfg, audio, true), false); // 安全模式
  const video = makeMediaElement("video", "local", "v-1", { soundEnabled: true, volume: 0.5 });
  assert.equal(isElementAudible(cfg, video), false); // 原声总开关关
  cfg.audio.videoSound = true;
  assert.equal(isElementAudible(cfg, video), false); // 总音量 0
  cfg.audio.volume = 0.8;
  assert.equal(isElementAudible(cfg, video), true);
  video.volume = 0;
  assert.equal(isElementAudible(cfg, video), false);
  const text = makeTextElement({ soundEnabled: true, volume: 1 });
  assert.equal(isElementAudible(cfg, text), false);
});

test("颜色校验与元素非法引用拒绝", () => {
  assert.equal(normalizeColor("#fff"), "#ffffff");
  assert.equal(normalizeColor("#0A84FF"), "#0a84ff");
  assert.equal(normalizeColor("red"), null);
  assert.equal(normalizeColor("#12345"), null);
  const badColor = validateConfig({ schemaVersion: 2, elements: [{ ...makeTextElement(), color: "red" }] });
  assert.equal(badColor.ok, false);
  const badNet = validateConfig({
    schemaVersion: 2,
    elements: [makeMediaElement("image", "network", "https://127.0.0.1/x.png")],
  });
  assert.equal(badNet.ok, false);
  const badKind = validateConfig({ schemaVersion: 2, elements: [{ id: "x", kind: "widget" }] });
  assert.equal(badKind.ok, false);
});

test("安全模式整表忽略 network 元素；不可见元素不渲染", () => {
  const cfg = defaultConfig();
  cfg.elements = [
    makeMediaElement("image", "network", "https://cdn.example.com/a.png", { id: "n1", playback: "always" }),
    makeMediaElement("image", "local", "asset-1", { id: "l1", playback: "always" }),
    { ...makeTextElement(), id: "t1", visible: false },
  ];
  assert.deepEqual(playableElements(cfg, false).map((e: BootElement) => e.id), ["n1", "l1"]);
  assert.deepEqual(playableElements(cfg, true).map((e: BootElement) => e.id), ["l1"]);
});

test("旧字段直改兼容 + 元素派生：text/playlist 直改经校验应用回元素", () => {
  const c = defaultConfig();
  c.text.content = "直改文字";
  c.playlist = [{ id: "p1", kind: "image", source: "local", ref: "asset-p", durationMs: 2000, muted: true }];
  const v = validateConfig(c);
  assert.equal(v.ok, true, v.errors.join(","));
  assert.equal(v.config.elements.find((e) => e.kind === "text")?.content, "直改文字");
  assert.ok(v.config.elements.some((e) => e.ref === "asset-p" && e.playback === "sequence"));
  // 元素编辑后派生兼容字段
  const c2 = defaultConfig();
  c2.elements[0].content = "元素文字"; c2.elements[0].x = 18; c2.elements[0].y = 12;
  deriveLegacyFromElements(c2);
  assert.equal(c2.text.content, "元素文字");
  assert.equal(c2.text.position, "top-left");
});

test("六项落点静态回归：预览共用渲染/类目钻入/拖动旋转缩放/双击改字/首帧同步", () => {
  const overlay = readFileSync(path.join(root, "src/client/overlay.ts"), "utf8");
  const settings = readFileSync(path.join(root, "src/client/settings.ts"), "utf8");
  const client = readFileSync(path.join(root, "src/client/index.ts"), "utf8");
  // 共用渲染器：预览与启动层同一 renderElements
  assert.ok(overlay.includes("export function renderElements"));
  assert.ok(settings.includes("renderElements(previewCanvas"));
  assert.ok(overlay.includes("renderElements(host"));
  // 首帧同步：createOverlay 内同步渲染，不用 setTimeout 延迟填充元素
  assert.ok(!overlay.includes("setTimeout(() => { try { playNext()"));
  assert.ok(overlay.includes("首帧"));
  // 编辑交互：拖动/缩放/旋转手柄/双击
  for (const m of ["bs-handle-resize", "bs-handle-rotate", "dblclick", "onEditText", "pointermove"]) {
    assert.ok(overlay.includes(m) || settings.includes(m), `应含 ${m}`);
  }
  // 类目钻入 + 顶部预览 + 实时刷新
  for (const m of ["catlist", "catrow", "backbar", "previewcanvas", "refreshPreview", "applyView", "CATEGORIES"]) {
    assert.ok(settings.includes(m), `settings 应含 ${m}`);
  }
  // 悬浮默认关：client 默认 never，设置开关写 always/never
  assert.ok(client.includes('currentConfig.entryMode ?? "never"'));
  assert.ok(settings.includes('cfg.entryMode = v ? "always" : "never"'));
  // 裁剪保守实现标记
  for (const m of ["trimStartMs", "trimEndMs", "reachedTrimEnd", "不改源文件"]) {
    assert.ok(overlay.includes(m), `overlay 应含 ${m}`);
  }
  const inv = readFileSync(path.join(root, "docs/invariants.md"), "utf8");
  for (const m of ["INV-B34", "INV-B35", "INV-B36", "INV-B37"]) {
    assert.ok(inv.includes(m), `invariants 应含 ${m}`);
  }
});
