// settings.ts — 最小设置面板（P0）：开关/安全模式/时长/文字/素材上传/导入导出/恢复默认/预览
// 苹果风：浅灰底、白卡片、系统蓝、语义色小面积。完整设置页 P1。
import { defaultConfig, exportConfig, type BootConfig } from "../core/config.ts";

export interface SettingsApi {
  save(cfg: BootConfig): Promise<boolean>;
  reset(): Promise<BootConfig | null>;
  importJson(json: string): Promise<BootConfig | null>;
  upload(file: File): Promise<{ id: string; kind: "video" | "image" } | null>;
  preview(cfg: BootConfig): void;
}

export function openSettings(cfgIn: BootConfig, api: SettingsApi): () => void {
  let cfg: BootConfig = JSON.parse(JSON.stringify(cfgIn));
  const host = document.createElement("div");
  host.setAttribute("data-dsh-bootscreen", "settings");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483001;";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
  <style>
    :host{all:initial;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif}
    .scrim{position:absolute;inset:0;background:rgba(0,0,0,.35)}
    .sheet{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(520px,92vw);max-height:88vh;overflow:auto;
      background:#f5f5f7;border-radius:20px;padding:20px;box-shadow:0 24px 60px rgba(0,0,0,.3);color:#1d1d1f}
    h2{font-size:17px;margin:0 0 4px}.sub{color:#6e6e73;font-size:12px;margin-bottom:14px}
    .card{background:#fff;border-radius:14px;padding:6px 14px;margin-bottom:12px}
    .row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #e8e8ed;font-size:14px}
    .row:last-child{border-bottom:0}
    input[type=number]{width:90px}input[type=text]{width:200px}
    input,select{border:1px solid #d2d2d7;border-radius:8px;padding:5px 8px;font-size:14px;background:#fff}
    button{border:0;border-radius:10px;padding:8px 14px;font-size:14px;background:#e8e8ed;color:#1d1d1f;cursor:pointer}
    button.primary{background:#0071e3;color:#fff}button.danger{color:#d70015}
    .bar{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}.msg{font-size:12px;color:#6e6e73;min-height:16px;margin-top:8px}
    .item{display:flex;justify-content:space-between;font-size:13px;padding:6px 0}
  </style>
  <div class="scrim"></div><div class="sheet" role="dialog" aria-label="DSH天幕设置">
    <h2>DSH 天幕</h2><div class="sub">启动过渡层 · 默认静音 · 任何异常自动消失 · Alt+Shift+B 打开本页</div>
    <div class="card">
      <label class="row">启用<input type="checkbox" id="enabled"></label>
      <label class="row">安全模式（禁网络/音频/写入）<input type="checkbox" id="safeMode"></label>
      <label class="row">显示设置入口按钮<input type="checkbox" id="entry"></label>
    </div>
    <div class="card">
      <label class="row">固定兜底时长 ms<input type="number" id="fallback" min="1000" max="15000" step="500"></label>
      <label class="row">最长展示硬上限 ms<input type="number" id="hard" min="2000" max="30000" step="500"></label>
      <label class="row">最短展示 ms<input type="number" id="minshow" min="0" max="5000" step="100"></label>
      <label class="row">循环<select id="loop"><option value="list">列表循环</option><option value="single">单条循环</option><option value="once">播完停止</option></select></label>
      <label class="row">文字<input type="text" id="text" maxlength="200"></label>
    </div>
    <div class="card"><div class="row"><span>本地素材（图片/视频）</span><button id="uploadBtn">上传</button></div>
      <div id="items"></div><input type="file" id="file" accept="image/*,video/*" hidden></div>
    <div class="card">
      <label class="row">视频原声（默认关）<input type="checkbox" id="videoSound"></label>
      <label class="row">音量 0–1（默认 0）<input type="number" id="volume" min="0" max="1" step="0.1"></label>
    </div>
    <div class="bar">
      <button class="primary" id="save">保存</button><button id="preview">预览</button>
      <button id="export">导出配置</button><button id="importBtn">导入配置</button>
      <button class="danger" id="reset">恢复默认</button><button id="close">关闭</button>
      <input type="file" id="importFile" accept="application/json" hidden>
    </div><div class="msg" id="msg"></div>
  </div>`;
  document.body.appendChild(host);
  const $ = (id: string) => root.querySelector("#" + id) as any;
  const msg = (t: string) => { $("msg").textContent = t; };
  const render = () => {
    $("enabled").checked = cfg.enabled; $("safeMode").checked = cfg.safeMode; $("entry").checked = cfg.showSettingsEntry;
    $("fallback").value = cfg.timing.fallbackMs; $("hard").value = cfg.timing.hardLimitMs;
    $("minshow").value = cfg.timing.minShowMs; $("loop").value = cfg.loop; $("text").value = cfg.text.content;
    $("videoSound").checked = cfg.audio.videoSound; $("volume").value = cfg.audio.volume;
    const box = $("items"); box.innerHTML = "";
    cfg.playlist.forEach((item, i) => {
      const div = document.createElement("div"); div.className = "item";
      const span = document.createElement("span"); span.textContent = `${item.kind} · ${item.source} · ${item.id}`;
      const del = document.createElement("button"); del.textContent = "移除";
      del.onclick = () => { cfg.playlist.splice(i, 1); render(); };
      div.append(span, del); box.appendChild(div);
    });
    if (!cfg.playlist.length) box.innerHTML = '<div class="item"><span>暂无素材，使用内置静态图+文字</span></div>';
  };
  const collect = (): BootConfig => {
    cfg.enabled = $("enabled").checked; cfg.safeMode = $("safeMode").checked; cfg.showSettingsEntry = $("entry").checked;
    cfg.timing.fallbackMs = Number($("fallback").value) || cfg.timing.fallbackMs;
    cfg.timing.hardLimitMs = Number($("hard").value) || cfg.timing.hardLimitMs;
    cfg.timing.minShowMs = Number($("minshow").value) || 0;
    cfg.loop = $("loop").value; cfg.text.content = $("text").value;
    cfg.audio.videoSound = $("videoSound").checked; cfg.audio.volume = Number($("volume").value) || 0;
    return cfg;
  };
  const close = () => { try { host.remove(); } catch { /* ignore */ } };
  $("close").onclick = close;
  (root.querySelector(".scrim") as HTMLElement).onclick = close;
  $("save").onclick = async () => { msg(await api.save(collect()) ? "已保存，下次启动生效" : "保存失败（宿主路由不可用？）"); };
  $("preview").onclick = () => api.preview(collect());
  $("reset").onclick = async () => {
    const fresh = await api.reset();
    cfg = fresh ?? defaultConfig(); render(); msg("已恢复默认（静音）");
  };
  $("export").onclick = () => {
    const blob = new Blob([exportConfig(collect())], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = "dsh-bootscreen-config.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("importBtn").onclick = () => $("importFile").click();
  $("importFile").onchange = async () => {
    const f = $("importFile").files?.[0]; if (!f) return;
    const imported = await api.importJson(await f.text());
    if (imported) { cfg = imported; render(); msg("导入成功"); } else msg("导入失败：配置校验未通过，已保留原配置");
  };
  $("uploadBtn").onclick = () => $("file").click();
  $("file").onchange = async () => {
    const f = $("file").files?.[0]; if (!f) return;
    const saved = await api.upload(f);
    if (!saved) { msg("上传失败：类型/大小不支持或安全模式禁止写入"); return; }
    cfg.playlist.push({ id: saved.id, kind: saved.kind, source: "local", ref: saved.id, durationMs: 4000, muted: true });
    render(); msg("素材已上传，点保存生效");
  };
  render();
  return close;
}
