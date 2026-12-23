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

test("版本与插件声明一致：package/cordis/VERSION/README 均为 v0.4.0，README 图≥5", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.name, "dsh-bootscreen"); assert.equal(pkg.version, "0.4.0");
  const versionTs = readFileSync(path.join(root, "src/core/version.ts"), "utf8");
  assert.ok(versionTs.includes('"0.4.0"'), "core VERSION 应与 package 一致");
  for (const f of ["README.md", "README.en.md"]) {
    const md = readFileSync(path.join(root, f), "utf8");
    assert.ok(md.includes("#v0.4.0"), `${f} 更新地址应带 #v0.4.0`);
    const imgs = md.match(/!\[[^\]]*\]\(docs\/images\/[^)]+\)/g) ?? [];
    assert.ok(imgs.length >= 5, `${f} 配图应≥5，实际 ${imgs.length}`);
  }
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

test("启动层无本程序图标；设置页按钮有 toast/忙碌反馈；桌面图标可自定义", () => {
  const overlay = readFileSync(path.join(root, "src/client/overlay.ts"), "utf8");
  assert.ok(!overlay.includes("canopyIconSvg"), "启动过渡层不得显示本程序图标");
  assert.ok(!overlay.includes('class="mark"'), "启动过渡层不得有品牌标记");
  assert.ok(overlay.includes("animated"), "overlay 应处理动图条目");
  const client = readFileSync(path.join(root, "src/client/index.ts"), "utf8");
  assert.ok(client.includes("overlayActive"), "展示期间应隐藏悬浮入口图标");
  const settings = readFileSync(path.join(root, "src/client/settings.ts"), "utf8");
  for (const marker of ["toast", "aria-live", "busy", "aria-busy", "customIconUrl", "downloadIco", "image/gif"]) {
    assert.ok(settings.includes(marker), `settings 应含 ${marker}`);
  }
});

test("v0.3.0 落点：快照先展示/流式/懒加载/拖放粘贴/填充/交叉淡化/进度线/死导出已删", () => {
  const client = readFileSync(path.join(root, "src/client/index.ts"), "utf8");
  for (const m of ["snapshotShowDecision", "hostCorrection", "terminate-disabled", "body: file"]) {
    assert.ok(client.includes(m), `client 应含 ${m}`);
  }
  assert.ok(!client.includes("file.arrayBuffer()"), "上传不得整文件 arrayBuffer");
  const overlay = readFileSync(path.join(root, "src/client/overlay.ts"), "utf8");
  for (const m of ["bs-backdrop", "progress", "renderTextTemplate", "renderElements", "mediaObjectFit", "trimStartMs"]) {
    assert.ok(overlay.includes(m), `overlay 应含 ${m}`);
  }
  const settings = readFileSync(path.join(root, "src/client/settings.ts"), "utf8");
  for (const m of ["IntersectionObserver", "data-thumb-src", "thumbSrc", "dragover", '"drop"', '"paste"',
    "precheckUpload", "handleUploadFiles", "mediaFit", "progressLine"]) {
    assert.ok(settings.includes(m), `settings 应含 ${m}`);
  }
  const host = sources(path.join(root, "src/host"));
  for (const m of ["saveAssetStream", "putCachedNetworkAssetStream", "networkAssetChunks", "shouldPersistTouch"]) {
    assert.ok(host.includes(m), `host 应含 ${m}`);
  }
  const routesStore = readFileSync(path.join(root, "src/host/routes.ts"), "utf8") +
    readFileSync(path.join(root, "src/host/store.ts"), "utf8");
  assert.ok(!routesStore.includes("Buffer.concat(chunks"), "网络/上传不得整文件 Buffer.concat（JSON 小 body 的 readBody 除外）");
  const all = sources(path.join(root, "src/core")) + sources(path.join(root, "src/client")) + sources(path.join(root, "src/host"));
  for (const dead of ["ICO_SIZES", "ICNS_SIZES", "windowsIconScript", "windowsRestoreScript", "interface ReadinessSignal"]) {
    assert.ok(!all.includes(dead), `死导出 ${dead} 应已删除`);
  }
  const inv = readFileSync(path.join(root, "docs/invariants.md"), "utf8");
  for (const m of ["INV-B28", "INV-B29", "INV-B30", "INV-B31", "INV-B32", "INV-B33"]) {
    assert.ok(inv.includes(m), `invariants 应含 ${m}`);
  }
});

test("v0.4.0 落点：面板首行版本徽标/画面条/滑杆全覆盖/九宫格/说明建议/immediately", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.dsh.client.immediately, true, "immediately 真机试验应开启");
  const settings = readFileSync(path.join(root, "src/client/settings.ts"), "utf8");
  for (const m of ["badge", "statusdot", "scenebar", "scenechip", "addscene", "ninegrid", "makeNineGrid",
    "fullscreenPreview", "caticon", "guideBody", "openIssues", "copySuggestionTemplate",
    "github.com/Mougic/dsh-bootscreen/issues", "firstFrameMs", "immediatelyNote"]) {
    assert.ok(settings.includes(m), `settings 应含 ${m}`);
  }
  // 滑杆全覆盖：无裸数字输入残留，唯一 type=number 是滑杆精确输入入口
  assert.ok(!settings.includes("makeNumber"), "不得残留裸数字输入组件");
  assert.equal((settings.match(/\.type = "number"/g) ?? []).length, 1, "仅精确输入入口可用 number");
  assert.ok(settings.includes('precise.type = "number"'));
  for (const m of ["sceneDuration", "enterMs", "exitMs", "cacheLimit", "probeInterval", "trimStart", "elDuration"]) {
    assert.ok(settings.includes(`makeSlider`) && settings.includes(m), `滑杆应覆盖 ${m}`);
  }
  // 一级模块八个
  for (const id of ["scene", "playback", "assets", "sound", "general", "icon", "data", "help"]) {
    assert.ok(settings.includes(`id: "${id}"`), `一级模块应含 ${id}`);
  }
  const overlay = readFileSync(path.join(root, "src/client/overlay.ts"), "utf8");
  for (const m of ["nextSceneIndex", "effectiveExitMs", "scene-layer", "animFromStyle", "exitDurationMs"]) {
    assert.ok(overlay.includes(m), `overlay 应含 ${m}`);
  }
  const client = readFileSync(path.join(root, "src/client/index.ts"), "utf8");
  for (const m of ["firstFrameMs", "preloadFirstSceneAssets", "degradeConfigForSnapshot", "immediately: true"]) {
    assert.ok(client.includes(m), `client 应含 ${m}`);
  }
  const inv = readFileSync(path.join(root, "docs/invariants.md"), "utf8");
  for (const m of ["INV-B38", "INV-B39", "INV-B40", "INV-B41", "INV-B42", "INV-B43"]) {
    assert.ok(inv.includes(m), `invariants 应含 ${m}`);
  }
});
