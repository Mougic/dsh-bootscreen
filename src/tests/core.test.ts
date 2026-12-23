import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultConfig, exportConfig, importConfig, isAllowedNetworkRef, isAudible, validateConfig } from "../core/config.ts";
import { parseSafety } from "../core/safety.ts";
import { BootStateMachine, isTerminal } from "../core/state-machine.ts";
import { ReadinessMerger, readyDelayMs } from "../core/readiness.ts";
import { nextIndex, playableItems } from "../core/playlist.ts";
import { makeLog, shouldAutoSafe } from "../core/log.ts";
import { checkAssetSize, sniffAsset } from "../core/assets.ts";

// 确定性伪随机（属性测试可复现）
function rng(seed: number) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }

test("默认配置：静音、音量0、原声/音乐关、最短600、淡出320、缓存200MB", () => {
  const c = defaultConfig();
  assert.equal(c.audio.volume, 0); assert.equal(c.audio.videoSound, false);
  assert.equal(c.audio.bgm.enabled, false); assert.equal(c.audio.bgm.volume, 0);
  assert.equal(c.timing.minShowMs, 600); assert.equal(c.timing.fadeOutMs, 320);
  assert.equal(c.cache.maxBytes, 200 * 1024 * 1024); assert.deepEqual(c.playlist, []);
  assert.equal(isAudible(c, null), false);
});

test("恢复默认=默认配置且静音；音频与门任一关即静音", () => {
  const c = defaultConfig();
  c.audio.videoSound = true; c.audio.volume = 0.8;
  assert.equal(isAudible(c, { id: "a", kind: "video", source: "local", ref: "a", durationMs: 1, muted: true }), false);
  assert.equal(isAudible(c, { id: "a", kind: "video", source: "local", ref: "a", durationMs: 1, muted: false }), true);
  assert.equal(isAudible(c, null, true), false); // 安全模式强制静音
  c.audio.volume = 0; assert.equal(isAudible(c, null), false);
});

test("配置校验：钳制、硬上限优先、未知字段忽略、类型错误拒绝", () => {
  const v = validateConfig({ timing: { fallbackMs: 99999, hardLimitMs: 3000, fadeOutMs: 10 }, unknown: 1 });
  assert.equal(v.ok, true);
  assert.equal(v.config.timing.hardLimitMs, 3000);
  assert.ok(v.config.timing.fallbackMs <= 3000);
  assert.equal(v.config.timing.fadeOutMs, 250);
  assert.equal(validateConfig({ enabled: "yes" }).ok, false);
  assert.equal(validateConfig(null).ok, false);
  assert.equal(validateConfig({ playlist: [{ kind: "video", source: "network", ref: "http://x.example/a.mp4" }] }).ok, false);
});

test("导入导出往返；损坏 JSON 拒绝并回退默认", () => {
  const c = defaultConfig(); c.text.content = "你好";
  const back = importConfig(exportConfig(c));
  assert.equal(back.ok, true); assert.equal(back.config.text.content, "你好");
  const bad = importConfig("{oops");
  assert.equal(bad.ok, false); assert.equal(bad.config.audio.volume, 0);
});

test("网络直链：仅 https 公网", () => {
  assert.equal(isAllowedNetworkRef("https://cdn.example.com/a.mp4"), true);
  assert.equal(isAllowedNetworkRef("http://cdn.example.com/a.mp4"), false);
  assert.equal(isAllowedNetworkRef("https://127.0.0.1/a.mp4"), false);
  assert.equal(isAllowedNetworkRef("https://192.168.1.1/a.mp4"), false);
  assert.equal(isAllowedNetworkRef("https://localhost/a.mp4"), false);
});

test("安全参数优先级：argv > env > config > default；禁用胜安全", () => {
  assert.equal(parseSafety({ argv: ["--dsh-disable-bootscreen"], env: { DSH_BOOTSCREEN: "1" }, config: { enabled: true } }).mode, "disabled");
  assert.equal(parseSafety({ argv: ["--dsh-bootscreen-safe"], env: { DSH_BOOTSCREEN: "0" } }).mode, "safe");
  assert.equal(parseSafety({ env: { DSH_BOOTSCREEN: "0" }, config: { enabled: true } }).mode, "disabled");
  assert.equal(parseSafety({ env: { DSH_BOOTSCREEN: "safe" } }).mode, "safe");
  assert.equal(parseSafety({ env: { DSH_BOOTSCREEN: "1" }, config: { enabled: false } }).mode, "enabled");
  assert.equal(parseSafety({ config: { enabled: false, safeMode: true } }).mode, "disabled");
  assert.equal(parseSafety({ config: { safeMode: true } }).mode, "safe");
  assert.equal(parseSafety({}).mode, "enabled");
  assert.equal(parseSafety({ env: { DSH_BOOTSCREEN: "banana" }, config: { enabled: false } }).mode, "disabled");
});

test("状态机：正常路径与跳过/熔断/禁用终态", () => {
  const sm = new BootStateMachine();
  assert.equal(sm.dispatch("start"), true); assert.equal(sm.state, "LOADING");
  assert.equal(sm.dispatch("first-frame"), true); assert.equal(sm.state, "SHOWING");
  assert.equal(sm.terminate("ready"), true); assert.equal(sm.state, "FADING_OUT");
  assert.equal(sm.dispatch("fade-done"), true); assert.equal(sm.state, "DESTROYED");

  const skip = new BootStateMachine(); skip.dispatch("start");
  skip.terminate("user-skip"); skip.dispatch("fade-timeout"); assert.equal(skip.state, "SKIPPED");
  const fail = new BootStateMachine(); fail.dispatch("start"); fail.terminate("circuit-break");
  assert.equal(fail.state, "FAILED");
  const dis = new BootStateMachine(); dis.terminate("disabled"); assert.equal(dis.state, "DESTROYED");
});

test("状态机属性：随机事件序列不进非法状态、终止单次、终态幂等、destroy 幂等", () => {
  const events = ["start", "first-frame", "placeholder-timeout", "ready", "fallback-timeout", "hard-limit",
    "user-skip", "circuit-break", "disabled", "fade-done", "fade-timeout", "preview-stop", "host-dispose"] as const;
  const rand = rng(42);
  for (let run = 0; run < 500; run++) {
    const sm = new BootStateMachine();
    let firstReason: string | null = null;
    for (let i = 0; i < 40; i++) {
      const ev = events[Math.floor(rand() * events.length)];
      const before = sm.state;
      sm.dispatch(ev as any);
      if (firstReason === null && sm.reason) firstReason = sm.reason;
      if (firstReason) assert.equal(sm.reason, firstReason, "reason 只记第一个");
      if (isTerminal(before)) assert.equal(sm.state, before, "终态不变");
      assert.ok(["IDLE", "LOADING", "SHOWING", "FADING_OUT", "DESTROYED", "SKIPPED", "FAILED"].includes(sm.state));
    }
    // 硬上限必达终态路径：非终态时 hard-limit 后淡出超时必终态
    if (!isTerminal(sm.state)) {
      if (sm.state === "IDLE") sm.dispatch("start");
      if (!sm.isLatched) sm.terminate("hard-limit");
      sm.dispatch("fade-timeout");
      assert.ok(isTerminal(sm.state));
    }
    assert.equal(sm.markDestroyed(), true);
    assert.equal(sm.markDestroyed(), false);
  }
});

test("就绪合并：强信号直达；中信号需连续2次+内容/最短时长；失败清零；只触发一次", () => {
  const m1 = new ReadinessMerger();
  assert.equal(m1.observe("dom-ready", true, { shownMs: 0, domHasContent: false }), true);
  assert.equal(m1.observe("dom-ready", true, { shownMs: 0, domHasContent: false }), false);

  const m2 = new ReadinessMerger();
  assert.equal(m2.observe("route-probe", true, { shownMs: 100, domHasContent: false }), false);
  assert.equal(m2.observe("route-probe", true, { shownMs: 200, domHasContent: false }), false); // 未满600且无内容
  assert.equal(m2.observe("route-probe", true, { shownMs: 700, domHasContent: false }), true);

  const m3 = new ReadinessMerger();
  m3.observe("route-probe", true, { shownMs: 0, domHasContent: true });
  m3.observe("route-probe", false, { shownMs: 0, domHasContent: true });
  assert.equal(m3.observe("route-probe", true, { shownMs: 0, domHasContent: true }), false);
  assert.equal(m3.observe("heartbeat", true, { shownMs: 0, domHasContent: true }), true);
  assert.equal(readyDelayMs(100, 600), 500); assert.equal(readyDelayMs(900, 600), 0);
});

test("播放列表：P0 只播本地；循环推进", () => {
  const items = [
    { id: "a", kind: "image" as const, source: "local" as const, ref: "a", durationMs: 1, muted: true },
    { id: "b", kind: "video" as const, source: "network" as const, ref: "https://cdn.example.com/b.mp4", durationMs: 1, muted: true },
  ];
  assert.equal(playableItems(items, false).length, 1);
  assert.equal(playableItems(items, true).length, 1);
  assert.equal(nextIndex(-1, 3, "list"), 0); assert.equal(nextIndex(2, 3, "list"), 0);
  assert.equal(nextIndex(2, 3, "once"), -1); assert.equal(nextIndex(1, 3, "single"), 1);
  assert.equal(nextIndex(0, 0, "list"), -1);
});

test("日志脱敏：路径/URL/文字不入日志；连续熔断自动安全", () => {
  const e = makeLog("terminate", { reason: "ready", path: "/Users/x/secret.mp4", url: "https://x/?token=1", text: "私密", shownMs: 123 });
  const s = JSON.stringify(e);
  assert.ok(!s.includes("secret") && !s.includes("token") && !s.includes("私密"));
  assert.equal(e.detail?.shownMs, 123);
  assert.equal(shouldAutoSafe(["ready", "circuit-break", "circuit-break"]), true);
  assert.equal(shouldAutoSafe(["circuit-break", "ready", "ready"]), false);
});

test("素材嗅探：魔数判定、伪装拒绝、大小上限", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(sniffAsset(png)?.kind, "image");
  const mp4 = new Uint8Array(16); mp4.set([0x66, 0x74, 0x79, 0x70], 4); mp4.set([0x69, 0x73, 0x6f, 0x6d], 8);
  assert.equal(sniffAsset(mp4)?.kind, "video");
  assert.equal(sniffAsset(new TextEncoder().encode("<script>alert(1)</script>")), null);
  assert.equal(checkAssetSize("image", 21 * 1024 * 1024), false);
  assert.equal(checkAssetSize("video", 50 * 1024 * 1024), true);
});
