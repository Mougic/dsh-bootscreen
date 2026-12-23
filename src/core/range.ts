// range.ts — HTTP Range 头解析（纯逻辑，单区间）
// 无 Range 头 → null（整文件 200）；合法 → range；越界/零后缀 → unsatisfiable（416）；
// 格式非法/多区间 → invalid（路由同样按 416 处理，不猜测客户端意图）。
export type RangeResult =
  | { kind: "range"; start: number; end: number; length: number }
  | { kind: "unsatisfiable" }
  | { kind: "invalid" };

export function parseRange(header: string | string[] | null | undefined, size: number): RangeResult | null {
  if (header === null || header === undefined) return null;
  const raw = Array.isArray(header) ? header.join(",") : String(header);
  const value = raw.trim();
  if (!value) return null;
  const total = Number.isFinite(size) ? Math.floor(size) : 0;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!m) return { kind: "invalid" };
  const [, startRaw, endRaw] = m;
  if (startRaw === "" && endRaw === "") return { kind: "invalid" };
  if (total <= 0) return { kind: "unsatisfiable" };

  if (startRaw === "") {
    // 后缀区间 bytes=-b：最后 b 字节；b=0 不可满足
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, total - suffix);
    return { kind: "range", start, end: total - 1, length: total - start };
  }

  const start = Number(startRaw);
  if (!Number.isSafeInteger(start)) return { kind: "invalid" };
  if (start >= total) return { kind: "unsatisfiable" };
  if (endRaw === "") return { kind: "range", start, end: total - 1, length: total - start };

  const endWanted = Number(endRaw);
  if (!Number.isSafeInteger(endWanted)) return { kind: "invalid" };
  if (endWanted < start) return { kind: "invalid" };
  const end = Math.min(endWanted, total - 1);
  return { kind: "range", start, end, length: end - start + 1 };
}

export function formatContentRange(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`;
}
export function formatUnsatisfiableRange(size: number): string {
  return `bytes */${Math.max(0, Math.floor(size) || 0)}`;
}
