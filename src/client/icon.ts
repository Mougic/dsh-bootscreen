// icon.ts — 天幕图标单一源（星幕弧顶）：顶部下垂弧线如幕布/天穹，弧下一点星光 + 地平线微光。
// 全彩版：深色圆角方形底 + 白弧 + 系统蓝星点（桌面图标包 / favicon / 播放层标记）。
// 单色版：currentColor 线条、无底色（官方设置子按钮 / 悬浮入口 / 设置标题，跟随宿主深浅色）。
// 16px 下只剩弧 + 点仍可辨识；线条端点圆头，留白 ≥ 边长 18%。

export type CanopyVariant = "color" | "mono";

/** 图标几何（viewBox 0 0 64 64），各处内嵌同一路径，不再各画一份。 */
const ARC = "M9 27 Q32 7 55 27"; // 主弧：幕布弧顶
const ARC_INNER = "M17 30 Q32 16 47 30"; // 内弧：层次（小尺寸下自然融合，不糊）
const HORIZON = "M16 51 H48"; // 地平线微光

export function canopyIconSvg(size = 24, variant: CanopyVariant = "mono"): string {
  const s = Math.max(8, Math.round(size));
  if (variant === "color") {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 64 64" aria-hidden="true">` +
      `<rect x="2" y="2" width="60" height="60" rx="14" fill="#1c1c22"/>` +
      `<path d="${ARC}" fill="none" stroke="#f5f5f7" stroke-width="4.6" stroke-linecap="round"/>` +
      `<path d="${ARC_INNER}" fill="none" stroke="rgba(245,245,247,.45)" stroke-width="3" stroke-linecap="round"/>` +
      `<circle cx="32" cy="39" r="4.2" fill="#0a84ff"/>` +
      `<circle cx="20" cy="42" r="1.6" fill="rgba(245,245,247,.75)"/>` +
      `<circle cx="45" cy="41" r="1.3" fill="rgba(245,245,247,.6)"/>` +
      `<path d="${HORIZON}" stroke="rgba(245,245,247,.5)" stroke-width="3" stroke-linecap="round"/>` +
      `</svg>`
    );
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 64 64" aria-hidden="true">` +
    `<path d="${ARC}" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="${ARC_INNER}" fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="3.4" stroke-linecap="round"/>` +
    `<circle cx="32" cy="39" r="4.6" fill="currentColor"/>` +
    `<path d="${HORIZON}" stroke="currentColor" stroke-opacity=".55" stroke-width="3.4" stroke-linecap="round"/>` +
    `</svg>`
  );
}

/** 全彩版 SVG 源码（图标包内的 .svg 源文件 / canvas 栅格化输入）。 */
export function canopySvgSource(size = 512): string {
  return canopyIconSvg(size, "color");
}

/** favicon 用的 data URI（全彩版）。 */
export function canopyFaviconDataUri(): string {
  return "data:image/svg+xml," + encodeURIComponent(canopyIconSvg(64, "color"));
}
