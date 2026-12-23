// playlist.ts — 播放列表推进（纯逻辑）
import type { LoopMode, PlaylistItem } from "./config.ts";

/** 安全模式/ P0：只播本地素材，网络条目整表忽略（网络播放 P1）。 */
export function playableItems(items: PlaylistItem[], _safeMode: boolean): PlaylistItem[] {
  // P0 无论是否安全模式都只播本地；P1 网络播放时安全模式仍整表忽略网络条目。
  return items.filter((i) => i.source === "local");
}

/** 下一条索引；-1 表示播完停。 */
export function nextIndex(current: number, length: number, loop: LoopMode): number {
  if (length <= 0) return -1;
  if (loop === "single") return Math.min(Math.max(current, 0), length - 1);
  const next = current + 1;
  if (next < length) return next;
  return loop === "list" ? 0 : -1;
}
