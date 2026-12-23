// assets.ts — 素材类型嗅探与上限（纯逻辑，不信扩展名）
export type AssetKind = "video" | "image" | "audio";
export const ASSET_LIMITS: Record<AssetKind, number> = {
  video: 100 * 1024 * 1024,
  image: 20 * 1024 * 1024,
  audio: 20 * 1024 * 1024,
};
/** 动图（GIF / 动画 WebP / APNG）单独上限：帧多体积大，静态图仍 20MB。 */
export const ANIMATED_IMAGE_LIMIT = 50 * 1024 * 1024;
export interface SniffResult { kind: AssetKind; ext: string; mime: string; animated?: boolean }

const starts = (b: Uint8Array, sig: number[], off = 0) => sig.every((v, i) => b[off + i] === v);
const ascii = (b: Uint8Array, s: string, off = 0) => [...s].every((c, i) => b[off + i] === c.charCodeAt(0));

/**
 * 动图标记扫描上限：NETSCAPE2.0（GIF 循环扩展，紧跟头部/全局色表）、acTL（APNG，
 * 规范要求在首个 IDAT 前）、ANIM/ANMF（动画 WebP，紧跟 VP8X）都在文件头附近。
 * 限前 64KB + 首字节 indexOf 快路径（引擎原生 memchr），大文件嗅探不再线性扫 1MB。
 * 取舍：标记异常地落在 64KB 之后的文件会被判为静态图（上限按静态图 20MB），
 * 这类文件不符合上述格式的常规布局；宁可少认动图，不为嗅探拖慢上传/播放路径。
 */
export const SNIFF_SCAN_LIMIT = 64 * 1024;

/** 在前 SNIFF_SCAN_LIMIT 内找 ASCII 标记（首字节 indexOf 快路径 + 逐字节核对）。 */
function containsAscii(bytes: Uint8Array, marker: string, limit = SNIFF_SCAN_LIMIT): boolean {
  const n = Math.min(bytes.length, limit);
  const view = bytes.subarray(0, n); // 视图限界：indexOf 不得扫到 limit 之外
  const first = marker.charCodeAt(0);
  let from = 0;
  while (from + marker.length <= n) {
    const i = view.indexOf(first, from);
    if (i < 0 || i + marker.length > n) return false;
    let ok = true;
    for (let j = 1; j < marker.length; j++) {
      if (bytes[i + j] !== marker.charCodeAt(j)) { ok = false; break; }
    }
    if (ok) return true;
    from = i + 1;
  }
  return false;
}
/**
 * 动图判定（纯逻辑）：APNG 看 acTL chunk；GIF 看多帧图形控制扩展（21 F9 出现 ≥2）
 * 或 NETSCAPE2.0 循环扩展；动画 WebP 看 ANIM/ANMF chunk。单帧 GIF 不算动图。
 */
export function isAnimatedImage(bytes: Uint8Array, ext: string): boolean {
  if (ext === "png") return containsAscii(bytes, "acTL");
  if (ext === "webp") return containsAscii(bytes, "ANIM") || containsAscii(bytes, "ANMF");
  if (ext === "gif") {
    if (containsAscii(bytes, "NETSCAPE2.0")) return true;
    let frames = 0;
    const n = Math.min(bytes.length, SNIFF_SCAN_LIMIT);
    for (let i = 0; i + 1 < n && frames < 2; i++) {
      if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) { frames++; i++; }
    }
    return frames >= 2;
  }
  return false;
}

export function sniffAsset(bytes: Uint8Array): SniffResult | null {
  if (bytes.length < 12) return null;
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47]))
    return { kind: "image", ext: "png", mime: "image/png", animated: isAnimatedImage(bytes, "png") };
  if (starts(bytes, [0xff, 0xd8, 0xff])) return { kind: "image", ext: "jpg", mime: "image/jpeg" };
  if (ascii(bytes, "GIF8"))
    return { kind: "image", ext: "gif", mime: "image/gif", animated: isAnimatedImage(bytes, "gif") };
  if (ascii(bytes, "RIFF") && ascii(bytes, "WEBP", 8))
    return { kind: "image", ext: "webp", mime: "image/webp", animated: isAnimatedImage(bytes, "webp") };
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

export function checkAssetSize(kind: AssetKind, bytes: number, animated = false): boolean {
  const limit = kind === "image" && animated ? ANIMATED_IMAGE_LIMIT : ASSET_LIMITS[kind];
  return bytes > 0 && bytes <= limit;
}

/**
 * 上传前按类型预检（client 用 file.type/扩展名粗判，只为提前拦截明显超限，
 * 最终判定仍是 host 嗅探+checkAssetSize）：gif/webp/png 可能为动图按 50MB，
 * 其余图片/音频 20MB、视频 100MB、未知类型按全局上限 100MB。
 */
export function uploadLimitForHint(hint: string): number {
  const h = hint.toLowerCase();
  if (h.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/.test(h)) return ASSET_LIMITS.video;
  if (h.startsWith("audio/") || /\.(mp3|m4a|ogg|wav)$/.test(h)) return ASSET_LIMITS.audio;
  if (/(gif|webp|png|apng)/.test(h)) return ANIMATED_IMAGE_LIMIT;
  if (h.startsWith("image/") || /\.(jpe?g|bmp|svg)$/.test(h)) return ASSET_LIMITS.image;
  return ASSET_LIMITS.video;
}

export interface UploadPrecheck { ok: boolean; limit: number }
/** 预检：size<=0 或超过粗判上限即拒（不发请求、不读文件内容）。 */
export function precheckUpload(size: number, hint: string): UploadPrecheck {
  const limit = uploadLimitForHint(hint);
  return { ok: Number.isFinite(size) && size > 0 && size <= limit, limit };
}
export const ASSET_ID_RE = /^[a-z0-9][a-z0-9-]{7,63}$/;
