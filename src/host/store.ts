// store.ts — host 本地存储：~/.dsh/bootscreen.json(0600) + 素材目录(0700) + 日志(限长轮转)
// 所有 IO 失败只降级/记内存计数，绝不抛到宿主启动路径。
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { defaultConfig, validateConfig, type BootConfig } from "../core/config.ts";
import { makeLog } from "../core/log.ts";
import { ASSET_ID_RE, checkAssetSize, sniffAsset } from "../core/assets.ts";

export function dshDir(): string {
  return process.env.DSH_BOOTSCREEN_HOME || path.join(os.homedir(), ".dsh");
}
const configPath = () => path.join(dshDir(), "bootscreen.json");
const assetsDir = () => path.join(dshDir(), "bootscreen-assets");
const logPath = () => path.join(dshDir(), "bootscreen.log.jsonl");
const LOG_MAX = 512 * 1024;

export interface LoadedConfig { config: BootConfig; invalid: boolean; exists: boolean }

export async function loadConfig(): Promise<LoadedConfig> {
  try {
    const raw = await fs.readFile(configPath(), "utf8");
    const parsed = JSON.parse(raw);
    const v = validateConfig(parsed);
    return { config: v.config, invalid: !v.ok, exists: true };
  } catch (e: any) {
    if (e && e.code === "ENOENT") return { config: defaultConfig(), invalid: false, exists: false };
    // 配置损坏：标记 invalid，client 按 Q6 直接跳过展示
    return { config: defaultConfig(), invalid: true, exists: true };
  }
}
export async function saveConfig(cfg: BootConfig): Promise<boolean> {
  try {
    await fs.mkdir(dshDir(), { recursive: true, mode: 0o700 });
    const tmp = configPath() + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(validateConfig(cfg).config, null, 2), { mode: 0o600 });
    await fs.rename(tmp, configPath());
    return true;
  } catch { return false; }
}
export async function appendLog(event: string, detail?: Record<string, unknown>): Promise<void> {
  try {
    await fs.mkdir(dshDir(), { recursive: true, mode: 0o700 });
    try {
      const st = await fs.stat(logPath());
      if (st.size > LOG_MAX) await fs.rename(logPath(), logPath() + ".1");
    } catch { /* 无日志文件 */ }
    await fs.appendFile(logPath(), JSON.stringify(makeLog(event, detail)) + "\n", { mode: 0o600 });
  } catch { /* 日志失败丢弃，绝不阻塞 */ }
}
export interface SavedAsset { id: string; kind: "video" | "image"; ext: string; mime: string; bytes: number }
export async function saveAsset(bytes: Buffer): Promise<SavedAsset | { error: string }> {
  const sniff = sniffAsset(bytes);
  if (!sniff) return { error: "UNSUPPORTED_TYPE" };
  if (sniff.kind === "audio") return { error: "AUDIO_P1" }; // 背景音乐 P1
  if (!checkAssetSize(sniff.kind, bytes.length)) return { error: "TOO_LARGE" };
  const id = "asset-" + randomBytes(8).toString("hex");
  try {
    await fs.mkdir(assetsDir(), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(assetsDir(), `${id}.${sniff.ext}`), bytes, { mode: 0o600 });
    return { id, kind: sniff.kind, ext: sniff.ext, mime: sniff.mime, bytes: bytes.length };
  } catch { return { error: "WRITE_FAILED" }; }
}
const EXT_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", webm: "video/webm",
};
export async function readAsset(id: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!ASSET_ID_RE.test(id)) return null;
  for (const ext of Object.keys(EXT_MIME)) {
    try {
      const bytes = await fs.readFile(path.join(assetsDir(), `${id}.${ext}`));
      return { bytes, mime: EXT_MIME[ext] };
    } catch { /* 试下一个扩展名 */ }
  }
  return null;
}
export async function deleteAsset(id: string): Promise<void> {
  if (!ASSET_ID_RE.test(id)) return;
  for (const ext of Object.keys(EXT_MIME)) {
    try { await fs.unlink(path.join(assetsDir(), `${id}.${ext}`)); } catch { /* 不存在忽略 */ }
  }
}
