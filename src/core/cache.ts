// cache.ts — 网络素材缓存 LRU 索引（纯逻辑）
// 索引只存 urlHash + 域名（脱敏）+ 大小/类型/最近使用，绝不存 URL 全文。
export interface CacheEntry {
  urlHash: string;
  host: string; // 仅域名，脱敏
  bytes: number;
  lastUsed: number; // epoch ms
  ext: string;
  mime: string;
}

const HASH_RE = /^[a-f0-9]{16,128}$/i;
const EXT_RE = /^[a-z0-9]{1,8}$/;

/** URL 脱敏：只留域名；解析失败返回空串。 */
export function urlHostOnly(ref: string): string {
  try {
    return new URL(ref).hostname.toLowerCase().slice(0, 253);
  } catch {
    return "";
  }
}

export function totalCacheBytes(entries: readonly CacheEntry[]): number {
  return entries.reduce((sum, e) => sum + (Number.isFinite(e.bytes) && e.bytes > 0 ? e.bytes : 0), 0);
}

/** 归一化外部索引（磁盘 index.json 可能损坏/被手改）：丢非法条目，同 hash 后者胜。 */
export function normalizeCacheIndex(input: unknown): CacheEntry[] {
  if (!Array.isArray(input)) return [];
  const byHash = new Map<string, CacheEntry>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.urlHash !== "string" || !HASH_RE.test(r.urlHash)) continue;
    if (typeof r.bytes !== "number" || !Number.isFinite(r.bytes) || r.bytes <= 0) continue;
    const ext = typeof r.ext === "string" && EXT_RE.test(r.ext) ? r.ext : "";
    if (!ext) continue;
    byHash.set(r.urlHash, {
      urlHash: r.urlHash,
      host: typeof r.host === "string" ? r.host.replace(/[^\w.\-:[\]]/g, "").slice(0, 253) : "",
      bytes: Math.floor(r.bytes),
      lastUsed: typeof r.lastUsed === "number" && Number.isFinite(r.lastUsed) ? r.lastUsed : 0,
      ext,
      mime: typeof r.mime === "string" ? r.mime.slice(0, 80) : "application/octet-stream",
    });
  }
  return [...byHash.values()];
}

const byOldest = (a: CacheEntry, b: CacheEntry) =>
  a.lastUsed - b.lastUsed || (a.urlHash < b.urlHash ? -1 : a.urlHash > b.urlHash ? 1 : 0);

export interface EvictionPlan {
  keep: CacheEntry[];
  evict: CacheEntry[];
  totalBytes: number; // keep 的总字节
}

/**
 * LRU 淘汰计划：按 lastUsed 从旧到新淘汰，直到总字节 <= maxBytes。
 * maxBytes<=0 表示不缓存：全部淘汰。keepHash 指向的条目永不淘汰（刚写入/正在用）。
 */
export function planCacheEviction(
  entries: readonly CacheEntry[],
  maxBytes: number,
  keepHash?: string,
): EvictionPlan {
  const cap = Number.isFinite(maxBytes) ? Math.floor(maxBytes) : 0;
  if (cap <= 0) return { keep: [], evict: [...entries], totalBytes: 0 };
  const sorted = [...entries].sort(byOldest);
  let total = totalCacheBytes(sorted);
  const evict: CacheEntry[] = [];
  const evicted = new Set<string>();
  for (const e of sorted) {
    if (total <= cap) break;
    if (keepHash && e.urlHash === keepHash) continue;
    evict.push(e);
    evicted.add(e.urlHash);
    total -= e.bytes;
  }
  return { keep: sorted.filter((e) => !evicted.has(e.urlHash)), evict, totalBytes: total };
}

export interface UpsertResult extends EvictionPlan {
  cached: boolean; // 新条目是否被缓存
}

/**
 * 写入/更新一条缓存索引并做 LRU 淘汰。
 * - maxBytes<=0：不缓存，索引清空（evict 为原全部条目，供 host 删文件）。
 * - 单条大于上限：不缓存且不淘汰既有条目（避免为放不下的文件清空缓存）。
 */
export function upsertCacheEntry(
  entries: readonly CacheEntry[],
  entry: CacheEntry,
  maxBytes: number,
): UpsertResult {
  const cap = Number.isFinite(maxBytes) ? Math.floor(maxBytes) : 0;
  if (cap <= 0) return { cached: false, keep: [], evict: [...entries], totalBytes: 0 };
  const rest = entries.filter((e) => e.urlHash !== entry.urlHash);
  if (entry.bytes > cap) {
    return { cached: false, keep: [...rest], evict: [], totalBytes: totalCacheBytes(rest) };
  }
  const plan = planCacheEviction([...rest, entry], cap, entry.urlHash);
  return { cached: true, ...plan };
}

/** 命中时刷新 lastUsed（LRU 触碰）；不存在返回原数组副本。 */
export function touchCacheEntry(entries: readonly CacheEntry[], urlHash: string, now: number): CacheEntry[] {
  return entries.map((e) => (e.urlHash === urlHash ? { ...e, lastUsed: now } : e));
}

/** 触碰落盘节流窗口：同条目 60s 内只写一次 index（LRU 精度让位于 IO）。 */
export const CACHE_TOUCH_THROTTLE_MS = 60_000;

/**
 * 是否该把这次命中触碰落盘：距上次落盘 lastUsed 不足窗口则跳过写 index。
 * 因跳过时磁盘 lastUsed 不变，窗口到期后的下一次命中必然触发写——
 * 每条目落盘频率被硬钳在 1 次/窗口，LRU 排序最多滞后一个窗口。
 */
export function shouldPersistTouch(
  entry: Pick<CacheEntry, "lastUsed">,
  now: number,
  windowMs = CACHE_TOUCH_THROTTLE_MS,
): boolean {
  if (!Number.isFinite(now)) return false;
  if (!Number.isFinite(entry.lastUsed) || entry.lastUsed <= 0) return true;
  return now - entry.lastUsed >= windowMs;
}
