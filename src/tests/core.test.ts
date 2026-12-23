import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultConfig, exportConfig, importConfig, isAllowedNetworkRef, isAudible, validateConfig } from "../core/config.ts";
import { parseSafety } from "../core/safety.ts";
import { BootStateMachine, isTerminal } from "../core/state-machine.ts";
import { ReadinessMerger, readyDelayMs } from "../core/readiness.ts";
import { nextIndex, playableItems } from "../core/playlist.ts";
import { createLogThrottle, makeLog, shouldAutoSafe } from "../core/log.ts";
import { ANIMATED_IMAGE_LIMIT, checkAssetSize, isAnimatedImage, sniffAsset } from "../core/assets.ts";
import { normalizeCacheIndex, planCacheEviction, touchCacheEntry, upsertCacheEntry, urlHostOnly } from "../core/cache.ts";
import { parseRange } from "../core/range.ts";
import { buildIco, buildIcns, buildWindowsIconRestoreScript, buildWindowsIconScript, parsePngSize } from "../core/icon-pack.ts";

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

test("播放列表：非安全模式放行 network，安全模式整表忽略 network；循环推进", () => {
  const items = [
    { id: "a", kind: "image" as const, source: "local" as const, ref: "a", durationMs: 1, muted: true },
    { id: "b", kind: "video" as const, source: "network" as const, ref: "https://cdn.example.com/b.mp4", durationMs: 1, muted: true },
  ];
  assert.deepEqual(playableItems(items, false).map((i) => i.id), ["a", "b"]);
  assert.deepEqual(playableItems(items, true).map((i) => i.id), ["a"]);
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

test("配置新字段：默认值与向后兼容（language/entryMode/faviconSync）", () => {
  const d = defaultConfig();
  assert.equal(d.language, "zh-CN"); assert.equal(d.entryMode, "never"); // 悬浮入口默认关
  assert.equal(d.showSettingsEntry, false); assert.equal(d.faviconSync, false);
  assert.equal(d.audio.volume, 0); // 默认静音不变
  // 旧配置（v1）迁移：auto/showSettingsEntry=true 均为旧默认值 → 新默认 never；显式 always 保留
  assert.equal(validateConfig({ showSettingsEntry: false }).config.entryMode, "never");
  assert.equal(validateConfig({ showSettingsEntry: true }).config.entryMode, "never");
  assert.equal(validateConfig({ entryMode: "auto" }).config.entryMode, "never");
  assert.equal(validateConfig({ entryMode: "always" }).config.entryMode, "always");
  // v2 显式 auto 原样保留；只给 entryMode 回写兼容字段
  const never = validateConfig({ schemaVersion: 2, entryMode: "never" }).config;
  assert.equal(never.showSettingsEntry, false);
  const auto = validateConfig({ schemaVersion: 2, entryMode: "auto", showSettingsEntry: false }).config;
  assert.equal(auto.entryMode, "auto"); assert.equal(auto.showSettingsEntry, true); // entryMode 为准
  assert.equal(validateConfig({ language: "en", faviconSync: true }).config.language, "en");
  assert.equal(validateConfig({ language: "en", faviconSync: true }).config.faviconSync, true);
  // 非法枚举拒绝
  assert.equal(validateConfig({ language: "fr" }).ok, false);
  assert.equal(validateConfig({ entryMode: "sometimes" }).ok, false);
  assert.equal(validateConfig({ faviconSync: "yes" }).ok, false);
  // 导入导出往返保留新字段
  const c = defaultConfig(); c.language = "en"; c.entryMode = "never"; c.showSettingsEntry = false; c.faviconSync = true;
  const back = importConfig(exportConfig(c));
  assert.equal(back.ok, true);
  assert.equal(back.config.language, "en"); assert.equal(back.config.entryMode, "never");
  assert.equal(back.config.faviconSync, true);
});

test("text.position/align 枚举校验", () => {
  assert.equal(validateConfig({ text: { position: "top-left", align: "right" } }).ok, true);
  assert.equal(validateConfig({ text: { position: "middle" } }).ok, false);
  assert.equal(validateConfig({ text: { align: "justify" } }).ok, false);
  assert.equal(validateConfig({ text: { position: 42 } }).ok, false);
  const v = validateConfig({ text: { position: "center" } });
  assert.equal(v.config.text.position, "center"); assert.equal(v.config.text.align, "center");
});

test("网络直链：内网段与凭据 URL 拒绝", () => {
  for (const bad of [
    "https://10.0.0.5/a.mp4", "https://172.16.0.1/a.mp4", "https://100.64.0.1/a.mp4",
    "https://169.254.1.1/a.mp4", "https://[::1]/a.mp4", "https://[fe80::1]/a.mp4",
    "https://user:pass@cdn.example.com/a.mp4", "https://foo.local/a.mp4",
  ]) assert.equal(isAllowedNetworkRef(bad), false, bad);
  assert.equal(isAllowedNetworkRef("https://172.32.0.1/a.mp4"), true);
});

test("自动安全：hidden-skip 不计熔断也不占名额", () => {
  assert.equal(shouldAutoSafe(["hidden-skip", "hidden-skip", "hidden-skip"]), false);
  assert.equal(shouldAutoSafe(["circuit-break", "hidden-skip", "hidden-skip"]), false);
  assert.equal(shouldAutoSafe(["circuit-break", "hidden-skip", "circuit-break"]), true);
  assert.equal(shouldAutoSafe(["circuit-break", "ready", "circuit-break"]), true);
  assert.equal(shouldAutoSafe(["circuit-break", "circuit-break", "ready", "ready"]), false);
});

test("日志节流：同事件窗口内合并，窗口后放行并报合并数", () => {
  const t = createLogThrottle(10000);
  assert.deepEqual(t.check("probe-timeout", 0), { allow: true, suppressed: 0 });
  assert.equal(t.shouldLog("probe-timeout", 100), false);
  assert.equal(t.shouldLog("probe-timeout", 5000), false);
  assert.equal(t.suppressed("probe-timeout"), 2);
  assert.equal(t.shouldLog("other", 5000), true); // 不同事件互不影响
  assert.deepEqual(t.check("probe-timeout", 10000), { allow: true, suppressed: 2 });
  assert.equal(t.suppressed("probe-timeout"), 0);
  t.reset("probe-timeout");
  assert.equal(t.shouldLog("probe-timeout", 10001), true);
});

test("缓存 LRU：超限淘汰最旧、触碰刷新、maxBytes=0 不缓存、单条超限不清空", () => {
  const e = (hash: string, bytes: number, lastUsed: number) =>
    ({ urlHash: hash.repeat(16), host: "cdn.example.com", bytes, lastUsed, ext: "mp4", mime: "video/mp4" });
  const entries = [e("a", 60, 1), e("b", 60, 2), e("c", 60, 3)];
  const plan = planCacheEviction(entries, 120);
  assert.deepEqual(plan.evict.map((x) => x.urlHash[0]), ["a"]);
  assert.equal(plan.totalBytes, 120);
  assert.deepEqual(planCacheEviction(entries, 0).keep, []);
  // 触碰 a 后 a 变最新，淘汰 b
  const touched = touchCacheEntry(entries, "a".repeat(16), 99);
  assert.deepEqual(planCacheEviction(touched, 120).evict.map((x) => x.urlHash[0]), ["b"]);
  // upsert 新条目淘汰最旧且保留新条目
  const up = upsertCacheEntry(entries, e("d", 60, 4), 120);
  assert.equal(up.cached, true);
  assert.deepEqual(up.keep.map((x) => x.urlHash[0]).sort(), ["c", "d"]);
  assert.deepEqual(up.evict.map((x) => x.urlHash[0]).sort(), ["a", "b"]);
  // maxBytes=0 不缓存
  const zero = upsertCacheEntry(entries, e("d", 10, 4), 0);
  assert.equal(zero.cached, false); assert.deepEqual(zero.keep, []);
  // 单条超上限：不缓存、不淘汰既有
  const big = upsertCacheEntry(entries, e("d", 999, 4), 120);
  assert.equal(big.cached, false); assert.equal(big.keep.length, 3); assert.deepEqual(big.evict, []);
  // 索引归一化与 URL 脱敏只留域名
  assert.equal(normalizeCacheIndex([{ urlHash: "zz", bytes: 1, ext: "mp4" }, null, "x"]).length, 0);
  assert.equal(normalizeCacheIndex(entries).length, 3);
  assert.equal(urlHostOnly("https://cdn.example.com:8443/a/b.mp4?token=secret"), "cdn.example.com");
  assert.equal(urlHostOnly("not a url"), "");
});

test("Range 解析矩阵", () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange("", 100), null);
  assert.deepEqual(parseRange("bytes=0-9", 100), { kind: "range", start: 0, end: 9, length: 10 });
  assert.deepEqual(parseRange("bytes=90-", 100), { kind: "range", start: 90, end: 99, length: 10 });
  assert.deepEqual(parseRange("bytes=-10", 100), { kind: "range", start: 90, end: 99, length: 10 });
  assert.deepEqual(parseRange("bytes=-200", 100), { kind: "range", start: 0, end: 99, length: 100 });
  assert.deepEqual(parseRange("bytes=0-999", 100), { kind: "range", start: 0, end: 99, length: 100 }); // 钳制
  assert.deepEqual(parseRange("bytes=99-99", 100), { kind: "range", start: 99, end: 99, length: 1 });
  assert.deepEqual(parseRange("bytes=100-", 100), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("bytes=-0", 100), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("bytes=0-", 0), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("bytes=50-40", 100), { kind: "invalid" });
  assert.deepEqual(parseRange("bytes=0-9,20-29", 100), { kind: "invalid" }); // 多区间不支持
  assert.deepEqual(parseRange("items=0-9", 100), { kind: "invalid" });
  assert.deepEqual(parseRange("bytes=abc-def", 100), { kind: "invalid" });
  assert.deepEqual(parseRange("bytes=-", 100), { kind: "invalid" });
});

function fakePng(size: number, fill = 0): Uint8Array {
  const b = new Uint8Array(33 + fill);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13); // IHDR length
  b.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  v.setUint32(16, size); v.setUint32(20, size);
  return b;
}

test("ICO/ICNS 组装：目录头、条目数、256 记 0、非法输入抛错", () => {
  assert.deepEqual(parsePngSize(fakePng(48)), { width: 48, height: 48 });
  assert.equal(parsePngSize(new Uint8Array(40)), null);
  const ico = buildIco([fakePng(256), fakePng(16), fakePng(32)]);
  const iv = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
  assert.equal(iv.getUint16(0, true), 0); assert.equal(iv.getUint16(2, true), 1);
  assert.equal(iv.getUint16(4, true), 3);
  assert.equal(ico[6], 16); assert.equal(ico[6 + 16], 32); assert.equal(ico[6 + 32], 0); // 256→0
  const firstOffset = iv.getUint32(6 + 12, true);
  assert.equal(firstOffset, 6 + 3 * 16);
  assert.equal(parsePngSize(ico.subarray(firstOffset))?.width, 16);
  assert.throws(() => buildIco([]));
  assert.throws(() => buildIco([new Uint8Array(40)]));
  assert.throws(() => buildIco([fakePng(512)]));

  const icns = buildIcns([fakePng(16), fakePng(128), fakePng(1024)]);
  assert.equal(String.fromCharCode(...icns.subarray(0, 4)), "icns");
  const cv = new DataView(icns.buffer, icns.byteOffset, icns.byteLength);
  assert.equal(cv.getUint32(4), icns.length);
  assert.equal(String.fromCharCode(...icns.subarray(8, 12)), "icp4");
  assert.throws(() => buildIcns([fakePng(48)])); // ICNS 无 48 PNG 条目类型
});

test("Windows 图标脚本：弹窗选快捷方式、备份、改图标、刷新缓存、含恢复与风险注释", () => {
  const script = buildWindowsIconScript();
  for (const marker of ["OpenFileDialog", "*.lnk", ".dsh-bootscreen.bak", "Copy-Item",
    "IconLocation", "ie4uinit.exe", "风险", "恢复"]) {
    assert.ok(script.includes(marker), `一键脚本应含 ${marker}`);
  }
  assert.ok(script.includes("dsh-bootscreen.ico"));
  // 文件名注入被拒，回退默认名
  assert.ok(!buildWindowsIconScript({ iconFileName: "x.ico'; Remove-Item C:\\" }).includes("Remove-Item"));
  const restore = buildWindowsIconRestoreScript();
  for (const marker of ["OpenFileDialog", ".dsh-bootscreen.bak", "Copy-Item", "ie4uinit.exe", "恢复"]) {
    assert.ok(restore.includes(marker), `恢复脚本应含 ${marker}`);
  }
});

test("动图嗅探：GIF多帧/NETSCAPE、动画WebP、APNG 判定；单帧不算动图；动图上限50MB", () => {
  const gifHead = [...Buffer.from("GIF89a")];
  const gce = [0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00];
  const gifAnim = new Uint8Array([...gifHead, ...new Array(20).fill(0), ...gce, 0x2c, ...gce, 0x3b]);
  assert.equal(sniffAsset(gifAnim)?.ext, "gif");
  assert.equal(sniffAsset(gifAnim)?.animated, true);
  const gifLoop = new Uint8Array([...gifHead, ...new Array(20).fill(0), ...Buffer.from("NETSCAPE2.0")]);
  assert.equal(isAnimatedImage(gifLoop, "gif"), true);
  const gifStill = new Uint8Array([...gifHead, ...new Array(20).fill(0), ...gce, 0x3b]);
  assert.equal(sniffAsset(gifStill)?.animated, false);
  const webpAnim = new Uint8Array(64);
  webpAnim.set([...Buffer.from("RIFF")], 0); webpAnim.set([...Buffer.from("WEBP")], 8);
  webpAnim.set([...Buffer.from("VP8X")], 12); webpAnim.set([...Buffer.from("ANIM")], 30);
  assert.equal(sniffAsset(webpAnim)?.animated, true);
  const webpStill = new Uint8Array(64);
  webpStill.set([...Buffer.from("RIFF")], 0); webpStill.set([...Buffer.from("WEBP")], 8);
  assert.equal(sniffAsset(webpStill)?.animated, false);
  const apng = new Uint8Array(64);
  apng.set([0x89, 0x50, 0x4e, 0x47], 0); apng.set([...Buffer.from("acTL")], 30);
  assert.equal(sniffAsset(apng)?.animated, true);
  const pngStill = new Uint8Array(64); pngStill.set([0x89, 0x50, 0x4e, 0x47], 0);
  assert.equal(sniffAsset(pngStill)?.animated, false);
  // 上限：动图 50MB、静态图 20MB 不变
  assert.equal(checkAssetSize("image", 30 * 1024 * 1024, true), true);
  assert.equal(checkAssetSize("image", ANIMATED_IMAGE_LIMIT + 1, true), false);
  assert.equal(checkAssetSize("image", 30 * 1024 * 1024, false), false);
  // 属性：随机字节永不误判为动图图片（魔数不符即 null）
  const rand = rng(7);
  for (let i = 0; i < 200; i++) {
    const b = new Uint8Array(64).map(() => Math.floor(rand() * 256));
    const s = sniffAsset(b);
    if (s?.animated) assert.equal(s.kind, "image");
  }
});

test("播放列表 animated 字段校验与往返；旧配置缺省静态", () => {
  const v = validateConfig({ playlist: [
    { kind: "image", source: "local", ref: "asset-1", animated: true },
    { kind: "image", source: "local", ref: "asset-2" },
  ] });
  assert.equal(v.ok, true);
  assert.equal(v.config.playlist[0].animated, true);
  assert.equal(v.config.playlist[1].animated, false);
  const back = importConfig(exportConfig(v.config));
  assert.equal(back.config.playlist[0].animated, true);
});

test("display 新字段：默认 cover+进度线开、旧配置缺省、非法枚举拒绝、往返保留", () => {
  const d = defaultConfig();
  assert.equal(d.display.fit, "cover");
  assert.equal(d.display.progressLine, true); // B8 默认开
  assert.equal(d.audio.volume, 0); // 默认静音不变
  assert.deepEqual(validateConfig({}).config.display, { fit: "cover", progressLine: true });
  const v = validateConfig({ display: { fit: "blur", progressLine: false } });
  assert.equal(v.ok, true);
  assert.deepEqual(v.config.display, { fit: "blur", progressLine: false });
  assert.equal(validateConfig({ display: { fit: "stretch" } }).ok, false);
  assert.equal(validateConfig({ display: { progressLine: "yes" } }).ok, false);
  assert.equal(validateConfig({ display: 42 }).ok, false);
  const back = importConfig(exportConfig(v.config));
  assert.deepEqual(back.config.display, { fit: "blur", progressLine: false });
});

test("文字变量：date/time/weekday/greeting 本地展开，未知变量原样保留", async () => {
  const { renderTextTemplate, greetingFor } = await import("../core/text-template.ts");
  const at = new Date(2026, 11, 23, 9, 5); // 2026-12-23 周三
  assert.equal(renderTextTemplate("{{date}} {{time}} {{weekday}}", at, "zh-CN"), "2026-12-23 09:05 周三");
  assert.equal(renderTextTemplate("{{ greeting }}，正在启动", at, "zh-CN"), "上午好，正在启动");
  assert.equal(renderTextTemplate("{{greeting}}", new Date(2026, 0, 1, 8, 0), "en"), "Good morning");
  assert.equal(renderTextTemplate("{{unknown}}", at, "zh-CN"), "{{unknown}}");
  assert.equal(renderTextTemplate("无变量", at, "zh-CN"), "无变量");
  assert.equal(greetingFor(3, "zh-CN"), "夜深了");
  assert.equal(greetingFor(19, "zh-CN"), "晚上好");
  // 属性：任意时刻四变量必被展开且无残留占位
  const rand = rng(11);
  for (let i = 0; i < 200; i++) {
    const d = new Date(2026, Math.floor(rand() * 12), 1 + Math.floor(rand() * 28),
      Math.floor(rand() * 24), Math.floor(rand() * 60));
    const out = renderTextTemplate("{{date}}|{{time}}|{{weekday}}|{{greeting}}", d, i % 2 ? "en" : "zh-CN");
    assert.ok(!out.includes("{{"), out);
    assert.equal(out.split("|").length, 4);
    assert.ok(out.split("|").every((x) => x.length > 0));
  }
});

test("动图嗅探扫描限 64KB：界内标记认、界外不认（A3 取舍）", async () => {
  const { SNIFF_SCAN_LIMIT } = await import("../core/assets.ts");
  assert.equal(SNIFF_SCAN_LIMIT, 64 * 1024);
  const mkGif = (markerAt: number) => {
    const b = new Uint8Array(markerAt + 64);
    b.set([...Buffer.from("GIF89a")], 0);
    b.set([...Buffer.from("NETSCAPE2.0")], markerAt);
    return b;
  };
  assert.equal(isAnimatedImage(mkGif(60 * 1024), "gif"), true);
  assert.equal(isAnimatedImage(mkGif(70 * 1024), "gif"), false); // 界外按静态图
  const apng = new Uint8Array(80 * 1024);
  apng.set([0x89, 0x50, 0x4e, 0x47], 0);
  apng.set([...Buffer.from("acTL")], 70 * 1024);
  assert.equal(sniffAsset(apng)?.animated, false);
  // 属性：标记随机落在界内必认
  const rand = rng(13);
  for (let i = 0; i < 50; i++) {
    const at = 16 + Math.floor(rand() * (SNIFF_SCAN_LIMIT - 64));
    assert.equal(isAnimatedImage(mkGif(at), "gif"), true, `offset ${at}`);
  }
});

test("上传预检：按类型粗判上限，超限/空文件拦截", async () => {
  const { precheckUpload, uploadLimitForHint } = await import("../core/assets.ts");
  const MB = 1024 * 1024;
  assert.equal(uploadLimitForHint("video/mp4"), 100 * MB);
  assert.equal(uploadLimitForHint("image/gif"), 50 * MB);
  assert.equal(uploadLimitForHint("image/jpeg"), 20 * MB);
  assert.equal(uploadLimitForHint("audio/mpeg"), 20 * MB);
  assert.equal(precheckUpload(30 * MB, "image/gif").ok, true); // 动图可能 50MB
  assert.equal(precheckUpload(30 * MB, "image/jpeg").ok, false);
  assert.equal(precheckUpload(101 * MB, "video/mp4").ok, false);
  assert.equal(precheckUpload(0, "image/png").ok, false);
  assert.equal(precheckUpload(Number.NaN, "image/png").ok, false);
});

test("缓存触碰节流：60s 内不落盘、到期必落盘（属性）", async () => {
  const { shouldPersistTouch, CACHE_TOUCH_THROTTLE_MS } = await import("../core/cache.ts");
  assert.equal(CACHE_TOUCH_THROTTLE_MS, 60_000);
  assert.equal(shouldPersistTouch({ lastUsed: 1000 }, 1000 + 59_999), false);
  assert.equal(shouldPersistTouch({ lastUsed: 1000 }, 1000 + 60_000), true);
  assert.equal(shouldPersistTouch({ lastUsed: 0 }, 1000), true);
  const rand = rng(17);
  for (let i = 0; i < 200; i++) {
    const last = Math.floor(rand() * 1e12);
    const now = last + Math.floor(rand() * 180_000);
    assert.equal(shouldPersistTouch({ lastUsed: last }, now), now - last >= 60_000);
  }
});
