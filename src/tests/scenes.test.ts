// scenes.test.ts — v0.4 多画面场景模型：v2→v3 迁移往返属性/上限钳制/动画钳制/快照降级/九宫格
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allElements, degradeConfigForSnapshot, effectiveEnterAnim, effectiveExitAnim, effectiveExitMs,
  exportConfig, importConfig, makeMediaElement, makeScene, makeTextElement, nextSceneIndex,
  textPositionToXY, validateConfig, xyToTextPosition, TEXT_POSITIONS,
  MAX_SCENES, MAX_TOTAL_ELEMENTS,
} from "../core/config.ts";

function rng(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }

test("v2 单画布自动迁移单场景，导入 v2/v3 导出恒 v3", () => {
  const v2 = {
    schemaVersion: 2,
    elements: [
      makeMediaElement("image", "local", "asset-1", { id: "el-a", playback: "always" }),
      makeTextElement({ id: "el-t", content: "你好" }),
    ],
    timing: { fallbackMs: 5000, hardLimitMs: 9000, minShowMs: 600, fadeOutMs: 300 },
  };
  const v = validateConfig(v2);
  assert.equal(v.ok, true, v.errors.join(","));
  assert.equal(v.config.schemaVersion, 3);
  assert.equal(v.config.scenes.length, 1);
  assert.equal(v.config.scenes[0].elements.length, 2);
  assert.equal(v.config.scenes[0].exitMs, 300); // 旧淡出时长迁入画面退出动画
  assert.equal(v.config.elements, v.config.scenes[0].elements); // 镜像同引用
  const exported = exportConfig(v.config);
  assert.equal(JSON.parse(exported).schemaVersion, 3);
  const back = importConfig(exported);
  assert.equal(back.ok, true);
  assert.deepEqual(back.config.scenes, v.config.scenes);
});

test("属性：随机 v2 配置 v2→v3 迁移往返不漂移、静音默认不破", () => {
  const rand = rng(42);
  for (let run = 0; run < 200; run++) {
    const n = Math.floor(rand() * 6);
    const elements = Array.from({ length: n }, (_, i) =>
      rand() < 0.5
        ? makeTextElement({ id: `t${i}`, x: rand() * 100, y: rand() * 100, content: `c${run}-${i}` })
        : makeMediaElement("image", "local", `asset-${i}`, { id: `m${i}`, playback: "always" }));
    const v = validateConfig({ schemaVersion: 2, elements });
    assert.equal(v.ok, true, v.errors.join(","));
    const c = v.config;
    assert.equal(c.scenes.length, 1);
    assert.deepEqual(c.scenes[0].elements.map((e) => e.id), elements.map((e) => e.id));
    for (const e of allElements(c)) {
      if (e.kind === "text" || e.kind === "image") {
        assert.equal(e.soundEnabled, false);
        assert.equal(e.volume, 0);
      }
    }
    const back = importConfig(exportConfig(c));
    assert.equal(back.ok, true);
    assert.deepEqual(back.config.scenes, c.scenes);
    assert.equal(back.config.entryMode, "never"); // 悬浮入口默认关不破
  }
});

test("多画面上限钳制：场景 ≤10、总元素 ≤100、id 全局去重、动画/时长钳制", () => {
  const scenes = Array.from({ length: 15 }, (_, i) => ({
    id: "dup-scene", name: `S${i}`, durationMs: 999999,
    enterAnim: "zoom", exitAnim: "slide-down", enterMs: 5000, exitMs: -5,
    elements: Array.from({ length: 20 }, () => makeTextElement({ id: "dup-el" })),
  }));
  const v = validateConfig({ schemaVersion: 3, scenes, scenePlayMode: "loop" });
  assert.equal(v.ok, true, v.errors.join(","));
  assert.equal(v.config.scenes.length, MAX_SCENES);
  assert.equal(allElements(v.config).length, MAX_TOTAL_ELEMENTS);
  assert.equal(new Set(v.config.scenes.map((s) => s.id)).size, MAX_SCENES);
  assert.equal(new Set(allElements(v.config).map((e) => e.id)).size, MAX_TOTAL_ELEMENTS);
  for (const sc of v.config.scenes) {
    assert.ok(sc.durationMs <= 60000 && sc.enterMs <= 1000 && sc.exitMs >= 0);
  }
  const bad = validateConfig({ schemaVersion: 3, scenes: [{ id: "s", enterAnim: "spin", elements: [] }] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("enterAnim:invalid")));
  const empty = validateConfig({ schemaVersion: 3, scenes: [] });
  assert.equal(empty.config.scenes.length, 1); // 至少一画面
});

test("场景推进状态机：顺序循环/单场景/播完停", () => {
  assert.equal(nextSceneIndex(0, 3, "loop"), 1);
  assert.equal(nextSceneIndex(2, 3, "loop"), 0);
  assert.equal(nextSceneIndex(2, 3, "once"), -1);
  assert.equal(nextSceneIndex(0, 3, "single"), -1);
  assert.equal(nextSceneIndex(0, 1, "loop"), -1);
  // 属性：loop 推进恒在界内
  const rand = rng(7);
  for (let i = 0; i < 500; i++) {
    const count = 2 + Math.floor(rand() * 9);
    const cur = Math.floor(rand() * count);
    const next = nextSceneIndex(cur, count, "loop");
    assert.ok(next >= 0 && next < count && next !== cur);
  }
});

test("进出动画钳制：就绪退出 ≤400ms、none 为 0、reduced-motion 降淡入淡出", () => {
  const sc = makeScene({ exitAnim: "zoom", exitMs: 1000 });
  assert.equal(effectiveExitMs(sc), 400);
  assert.equal(effectiveExitMs(makeScene({ exitAnim: "fade", exitMs: 250 })), 250);
  assert.equal(effectiveExitMs(makeScene({ exitAnim: "none", exitMs: 800 })), 0);
  assert.equal(effectiveExitMs(sc, true), 80);
  assert.equal(effectiveExitMs(null), 320);
  assert.equal(effectiveEnterAnim("blur", true), "fade");
  assert.equal(effectiveEnterAnim("none", true), "none");
  assert.equal(effectiveExitAnim("slide-down", true), "fade");
  assert.equal(effectiveExitAnim("zoom", false), "zoom");
});

test("快照体积上限降级：超限只留第一画面，仍超限放弃", () => {
  const cfg = validateConfig({
    schemaVersion: 3,
    scenes: [
      makeScene({ id: "s1", elements: [makeTextElement({ content: "首帧" })] }),
      makeScene({ id: "s2", elements: [makeTextElement({ id: "x", content: "长".repeat(200) })] }),
    ],
  }).config;
  const full = JSON.stringify(cfg).length;
  assert.equal(degradeConfigForSnapshot(cfg, full + 10), cfg);
  const degraded = degradeConfigForSnapshot(cfg, full - 10);
  assert.ok(degraded);
  assert.equal(degraded.scenes.length, 1);
  assert.equal(degraded.scenes[0].id, "s1");
  assert.equal(degradeConfigForSnapshot(cfg, 10), null);
});

test("文字位置九宫格：9 预设坐标互异、坐标反查最近预设", () => {
  assert.equal(TEXT_POSITIONS.length, 9);
  const coords = TEXT_POSITIONS.map((p) => textPositionToXY(p));
  assert.equal(new Set(coords.map((c) => `${c.x},${c.y}`)).size, 9);
  for (const pos of TEXT_POSITIONS) {
    const xy = textPositionToXY(pos);
    assert.equal(xyToTextPosition(xy.x, xy.y), pos);
  }
});
