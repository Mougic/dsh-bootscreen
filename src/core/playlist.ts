// playlist.ts — 播放列表推进（纯逻辑）
import type { LoopMode, PlaylistItem } from "./config.ts";

/**
 * 可播条目：非安全模式放行 network（经 host 缓存路由播放，https 校验在配置层）；
 * 安全模式整表忽略 network 条目，只播本地（本地优先、安全参数最高优先级）。
 */
export function playableItems(items: PlaylistItem[], safeMode: boolean): PlaylistItem[] {
  return safeMode ? items.filter((i) => i.source === "local") : [...items];
}

/** 下一条索引；-1 表示播完停。 */
export function nextIndex(current: number, length: number, loop: LoopMode): number {
  if (length <= 0) return -1;
  if (loop === "single") return Math.min(Math.max(current, 0), length - 1);
  const next = current + 1;
  if (next < length) return next;
  return loop === "list" ? 0 : -1;
}
