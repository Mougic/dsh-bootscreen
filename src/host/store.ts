// store.ts — host 本地存储：~/.dsh/bootscreen.json(0600) + 素材目录(0700) + 日志(限长轮转)
// + 网络缓存目录 bootscreen-cache/(0700，index.json 只存 urlHash+域名，URL 全文不落盘)。
// 所有 IO 失败只降级/记内存计数，绝不抛到宿主启动路径。
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { defaultConfig, validateConfig, type BootConfig } from "../core/config.ts";
import { makeLog, sanitizeDetail, type LogEntry } from "../core/log.ts";
import { ASSET_ID_RE, checkAssetSize, sniffAsset, type AssetKind } from "../core/assets.ts";
import {
  normalizeCacheIndex, totalCacheBytes, touchCacheEntry, upsertCacheEntry, urlHostOnly,
  type CacheEntry,
} from "../core/cache.ts";

export function dshDir(): string {
  return process.env.DSH_BOOTSCREEN_HOME || path.join(os.homedir(), ".dsh");
}
const configPath = () => path.join(dshDir(), "bootscreen.json");
const assetsDir = () => path.join(dshDir(), "bootscreen-assets");
const logPath = () => path.join(dshDir(), "bootscreen.log.jsonl");
export const cacheDir = () => path.join(dshDir(), "bootscreen-cache");
const cacheIndexPath = () => path.join(cacheDir(), "index.json");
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
    // 配置损坏：标记 invalid，client 跳过展示但入口仍可进设置恢复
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

// 目录就绪状态缓存：appendLog 不再每次 mkdir（探活刷屏时省 IO）
let logDirReadyFor: string | null = null;
export async function appendLog(event: string, detail?: Record<string, unknown>): Promise<void> {
  try {
    const dir = dshDir();
    if (logDirReadyFor !== dir) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      logDirReadyFor = dir;
    }
    try {
      const st = await fs.stat(logPath());
      if (st.size > LOG_MAX) await fs.rename(logPath(), logPath() + ".1");
    } catch { /* 无日志文件 */ }
    await fs.appendFile(logPath(), JSON.stringify(makeLog(event, detail)) + "\n", { mode: 0o600 });
  } catch {
    logDirReadyFor = null; // 下次重试建目录
    /* 日志失败丢弃，绝不阻塞 */
  }
}

/**
 * 读日志尾部 n 条（诊断用）。写入时已脱敏，读出时再过一遍脱敏（防手改文件混入敏感内容）；
 * 坏行跳过。只读文件尾部窗口，不整读大文件。
 */
export async function readLogTail(n = 50): Promise<LogEntry[]> {
  const limit = Math.min(500, Math.max(1, Math.floor(n) || 50));
  try {
    const st = await fs.stat(logPath());
    const windowBytes = Math.min(st.size, 256 * 1024);
    const buf = Buffer.alloc(windowBytes);
    const handle = await fs.open(logPath(), "r");
    try {
      await handle.read(buf, 0, windowBytes, st.size - windowBytes);
    } finally { await handle.close(); }
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
    const entries: LogEntry[] = [];
    for (const line of lines.slice(-limit)) {
      try {
        const raw = JSON.parse(line);
        if (!raw || typeof raw !== "object" || typeof raw.event !== "string") continue;
        const entry = makeLog(raw.event, raw.detail, new Date());
        // 保留原始时间戳（仅当是合法 ISO 串），detail 已由 makeLog 重新脱敏
        if (typeof raw.ts === "string" && !Number.isNaN(Date.parse(raw.ts))) entry.ts = raw.ts;
        const detail = sanitizeDetail(raw.detail);
        if (detail) entry.detail = detail; else delete entry.detail;
        entries.push(entry);
      } catch { /* 坏行跳过 */ }
    }
    return entries;
  } catch { return []; }
}

// ---- 素材（本地上传：video/image/audio） ----

export interface SavedAsset { id: string; kind: AssetKind; ext: string; mime: string; bytes: number }
export async function saveAsset(bytes: Buffer): Promise<SavedAsset | { error: string }> {
  const sniff = sniffAsset(bytes);
  if (!sniff) return { error: "UNSUPPORTED_TYPE" };
  if (!checkAssetSize(sniff.kind, bytes.length)) return { error: "TOO_LARGE" };
  const id = "asset-" + randomBytes(8).toString("hex");
  try {
    await fs.mkdir(assetsDir(), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(assetsDir(), `${id}.${sniff.ext}`), bytes, { mode: 0o600 });
    return { id, kind: sniff.kind, ext: sniff.ext, mime: sniff.mime, bytes: bytes.length };
  } catch { return { error: "WRITE_FAILED" }; }
}

const EXT_INFO: Record<string, { mime: string; kind: AssetKind }> = {
  png: { mime: "image/png", kind: "image" },
  jpg: { mime: "image/jpeg", kind: "image" },
  gif: { mime: "image/gif", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
  mp4: { mime: "video/mp4", kind: "video" },
  webm: { mime: "video/webm", kind: "video" },
  mp3: { mime: "audio/mpeg", kind: "audio" },
  m4a: { mime: "audio/mp4", kind: "audio" },
  ogg: { mime: "audio/ogg", kind: "audio" },
};

export interface AssetInfo { id: string; kind: AssetKind; ext: string; mime: string; bytes: number }
export interface AssetHandle extends AssetInfo {
  size: number; // = bytes，Range 计算用
  /** 分段读 [start,end]（含端点，自动钳制）；用 fs.open/read，不整文件进内存。 */
  readRange(start: number, end: number): Promise<Buffer>;
}

function fileHandle(filePath: string, info: AssetInfo): AssetHandle {
  return {
    ...info,
    size: info.bytes,
    async readRange(start: number, end: number): Promise<Buffer> {
      const from = Math.max(0, Math.floor(start) || 0);
      const to = Math.min(info.bytes - 1, Math.floor(end));
      if (info.bytes === 0 || to < from) return Buffer.alloc(0);
      const length = to - from + 1;
      const buf = Buffer.alloc(length);
      const handle = await fs.open(filePath, "r");
      try {
        let done = 0;
        while (done < length) {
          const { bytesRead } = await handle.read(buf, done, length - done, from + done);
          if (bytesRead === 0) break;
          done += bytesRead;
        }
        return done === length ? buf : buf.subarray(0, done);
      } finally { await handle.close(); }
    },
  };
}

/** stat 素材（不读内容）；不存在/非法 id 返回 null。 */
export async function statAsset(id: string): Promise<AssetInfo | null> {
  const handle = await openAsset(id);
  if (!handle) return null;
  const { readRange: _ignored, size: _size, ...info } = handle;
  return info;
}

/** 打开素材句柄：stat + 分段读。100MB 视频不整读，路由按 Range/分块流出。 */
export async function openAsset(id: string): Promise<AssetHandle | null> {
  if (!ASSET_ID_RE.test(id)) return null;
  for (const [ext, meta] of Object.entries(EXT_INFO)) {
    const filePath = path.join(assetsDir(), `${id}.${ext}`);
    try {
      const st = await fs.stat(filePath);
      if (!st.isFile()) continue;
      return fileHandle(filePath, { id, kind: meta.kind, ext, mime: meta.mime, bytes: st.size });
    } catch { /* 试下一个扩展名 */ }
  }
  return null;
}

export interface ReadAssetResult extends AssetHandle {
  /** 仅当传入 range 时为该区间字节切片；未传 range 时不整读，slice 为 undefined，用 readRange 分段读。bytes 始终为文件总字节数。 */
  slice?: Buffer;
  start?: number;
  end?: number;
}
export async function readAsset(
  id: string,
  range?: { start: number; end: number },
): Promise<ReadAssetResult | null> {
  const handle = await openAsset(id);
  if (!handle) return null;
  if (!range) return handle;
  const slice = await handle.readRange(range.start, range.end);
  return { ...handle, slice, start: range.start, end: range.start + slice.length - 1 };
}

export async function deleteAsset(id: string): Promise<void> {
  if (!ASSET_ID_RE.test(id)) return;
  for (const ext of Object.keys(EXT_INFO)) {
    try { await fs.unlink(path.join(assetsDir(), `${id}.${ext}`)); } catch { /* 不存在忽略 */ }
  }
}

/** 素材清单（id/kind/ext/mime/bytes），只认自有命名与已知扩展名。 */
export async function listAssets(): Promise<AssetInfo[]> {
  try {
    const names = await fs.readdir(assetsDir());
    const out: AssetInfo[] = [];
    for (const name of names) {
      const dot = name.lastIndexOf(".");
      if (dot <= 0) continue;
      const id = name.slice(0, dot);
      const ext = name.slice(dot + 1).toLowerCase();
      const meta = EXT_INFO[ext];
      if (!meta || !ASSET_ID_RE.test(id)) continue;
      try {
        const st = await fs.stat(path.join(assetsDir(), name));
        if (st.isFile()) out.push({ id, kind: meta.kind, ext, mime: meta.mime, bytes: st.size });
      } catch { /* 竞态删除忽略 */ }
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } catch { return []; }
}

export interface CleanupResult { removed: string[]; removedBytes: number; kept: number }
/** 清理孤儿素材：删除不在 keepIds 中的自有素材文件；未知文件一律不动。 */
export async function cleanupOrphans(keepIds: Iterable<string>): Promise<CleanupResult> {
  const keep = new Set(keepIds);
  const assets = await listAssets();
  const removed: string[] = [];
  let removedBytes = 0;
  let kept = 0;
  for (const asset of assets) {
    if (keep.has(asset.id)) { kept += 1; continue; }
    await deleteAsset(asset.id);
    removed.push(asset.id);
    removedBytes += asset.bytes;
  }
  return { removed, removedBytes, kept };
}

// ---- 网络缓存（cacheDir + index.json，LRU 淘汰删文件；安全模式禁写） ----

export function cacheUrlHash(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

let cacheLock: Promise<unknown> = Promise.resolve();
function withCacheLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = cacheLock.then(fn, fn);
  cacheLock = run.then(() => undefined, () => undefined);
  return run;
}

async function readCacheIndex(): Promise<CacheEntry[]> {
  try {
    return normalizeCacheIndex(JSON.parse(await fs.readFile(cacheIndexPath(), "utf8")));
  } catch { return []; }
}
async function writeCacheIndex(entries: CacheEntry[]): Promise<void> {
  await fs.mkdir(cacheDir(), { recursive: true, mode: 0o700 });
  const tmp = cacheIndexPath() + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(entries, null, 2), { mode: 0o600 });
  await fs.rename(tmp, cacheIndexPath());
}
async function deleteCacheFile(entry: Pick<CacheEntry, "urlHash" | "ext">): Promise<void> {
  try { await fs.unlink(path.join(cacheDir(), `${entry.urlHash}.${entry.ext}`)); } catch { /* 不存在忽略 */ }
}

export interface CacheUsage { entries: number; bytes: number }
export async function networkCacheUsage(): Promise<CacheUsage> {
  const entries = await readCacheIndex();
  return { entries: entries.length, bytes: totalCacheBytes(entries) };
}
export async function listCacheEntries(): Promise<CacheEntry[]> {
  return readCacheIndex();
}

export interface CachedHandle {
  urlHash: string;
  host: string;
  ext: string;
  mime: string;
  bytes: number;
  size: number;
  lastUsed: number;
  readRange(start: number, end: number): Promise<Buffer>;
}

/** 查缓存命中：文件在才算命中，并刷新 lastUsed（LRU 触碰落盘）。 */
export async function getCachedNetworkAsset(url: string): Promise<CachedHandle | null> {
  const urlHash = cacheUrlHash(url);
  return withCacheLock(async () => {
    const entries = await readCacheIndex();
    const entry = entries.find((e) => e.urlHash === urlHash);
    if (!entry) return null;
    const filePath = path.join(cacheDir(), `${entry.urlHash}.${entry.ext}`);
    try {
      const st = await fs.stat(filePath);
      if (!st.isFile() || st.size === 0) throw new Error("missing");
      const now = Date.now();
      try { await writeCacheIndex(touchCacheEntry(entries, urlHash, now)); } catch { /* 触碰失败不挡播放 */ }
      const info: AssetInfo = {
        id: urlHash, kind: entry.mime.startsWith("video/") ? "video" : "image",
        ext: entry.ext, mime: entry.mime, bytes: st.size,
      };
      const handle = fileHandle(filePath, info);
      return {
        urlHash, host: entry.host, ext: entry.ext, mime: entry.mime,
        bytes: st.size, size: st.size, lastUsed: now, readRange: handle.readRange,
      };
    } catch {
      // 索引有、文件没了：清掉失效条目
      try { await writeCacheIndex(entries.filter((e) => e.urlHash !== urlHash)); } catch { /* ignore */ }
      return null;
    }
  });
}

export interface PutCacheOptions { maxBytes: number; safeMode?: boolean }
/**
 * 写缓存：安全模式禁写（返回 null）；maxBytes<=0 不缓存；单条超上限不缓存；
 * LRU 淘汰的条目同步删文件。索引只存 urlHash+域名。
 */
export async function putCachedNetworkAsset(
  url: string,
  bytes: Buffer,
  meta: { ext: string; mime: string },
  options: PutCacheOptions,
): Promise<CacheEntry | null> {
  if (options.safeMode) return null;
  if (!Number.isFinite(options.maxBytes) || options.maxBytes <= 0) return null;
  if (bytes.length === 0 || bytes.length > options.maxBytes) return null;
  const entry: CacheEntry = {
    urlHash: cacheUrlHash(url),
    host: urlHostOnly(url),
    bytes: bytes.length,
    lastUsed: Date.now(),
    ext: meta.ext,
    mime: meta.mime,
  };
  return withCacheLock(async () => {
    try {
      const entries = await readCacheIndex();
      const result = upsertCacheEntry(entries, entry, options.maxBytes);
      if (!result.cached) return null;
      await fs.mkdir(cacheDir(), { recursive: true, mode: 0o700 });
      const filePath = path.join(cacheDir(), `${entry.urlHash}.${entry.ext}`);
      const tmp = filePath + ".tmp";
      await fs.writeFile(tmp, bytes, { mode: 0o600 });
      await fs.rename(tmp, filePath);
      // 同 URL 旧扩展名文件清理 + LRU 淘汰删文件
      for (const old of entries) {
        if (old.urlHash === entry.urlHash && old.ext !== entry.ext) await deleteCacheFile(old);
      }
      for (const evicted of result.evict) await deleteCacheFile(evicted);
      await writeCacheIndex(result.keep);
      return entry;
    } catch { return null; }
  });
}

/** 清空网络缓存（删文件+索引）。恢复类操作，安全模式下亦可执行。 */
export async function clearNetworkCache(): Promise<{ removed: number; bytes: number }> {
  return withCacheLock(async () => {
    const entries = await readCacheIndex();
    for (const entry of entries) await deleteCacheFile(entry);
    try { await fs.unlink(cacheIndexPath()); } catch { /* 不存在忽略 */ }
    return { removed: entries.length, bytes: totalCacheBytes(entries) };
  });
}
