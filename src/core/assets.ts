// assets.ts — 素材类型嗅探与上限（纯逻辑，不信扩展名）
export type AssetKind = "video" | "image" | "audio";
export const ASSET_LIMITS: Record<AssetKind, number> = {
  video: 100 * 1024 * 1024,
  image: 20 * 1024 * 1024,
  audio: 20 * 1024 * 1024,
};
export interface SniffResult { kind: AssetKind; ext: string; mime: string }

const starts = (b: Uint8Array, sig: number[], off = 0) => sig.every((v, i) => b[off + i] === v);
const ascii = (b: Uint8Array, s: string, off = 0) => [...s].every((c, i) => b[off + i] === c.charCodeAt(0));

export function sniffAsset(bytes: Uint8Array): SniffResult | null {
  if (bytes.length < 12) return null;
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47])) return { kind: "image", ext: "png", mime: "image/png" };
  if (starts(bytes, [0xff, 0xd8, 0xff])) return { kind: "image", ext: "jpg", mime: "image/jpeg" };
  if (ascii(bytes, "GIF8")) return { kind: "image", ext: "gif", mime: "image/gif" };
  if (ascii(bytes, "RIFF") && ascii(bytes, "WEBP", 8)) return { kind: "image", ext: "webp", mime: "image/webp" };
  if (ascii(bytes, "ftyp", 4)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand.startsWith("M4A")) return { kind: "audio", ext: "m4a", mime: "audio/mp4" };
    return { kind: "video", ext: "mp4", mime: "video/mp4" };
  }
  if (starts(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: "video", ext: "webm", mime: "video/webm" };
  if (ascii(bytes, "ID3") || starts(bytes, [0xff, 0xfb])) return { kind: "audio", ext: "mp3", mime: "audio/mpeg" };
  if (ascii(bytes, "OggS")) return { kind: "audio", ext: "ogg", mime: "audio/ogg" };
  return null;
}

export function checkAssetSize(kind: AssetKind, bytes: number): boolean {
  return bytes > 0 && bytes <= ASSET_LIMITS[kind];
}
export const ASSET_ID_RE = /^[a-z0-9][a-z0-9-]{7,63}$/;
