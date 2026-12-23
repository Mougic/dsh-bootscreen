// icon-pack.ts — 桌面图标包纯逻辑：PNG 组装 ICO / ICNS + Windows 一键/恢复脚本生成。
// 只组装字节与生成脚本文本，不写文件、不执行脚本（下载与运行都由用户显式操作）。
export const ICO_SIZES = [16, 32, 48, 64, 128, 256] as const;
export const ICNS_SIZES = [16, 32, 64, 128, 256, 512, 1024] as const;

export interface PngImage { bytes: Uint8Array; width: number; height: number }

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 读 PNG IHDR 尺寸；非 PNG/截断返回 null。 */
export function parsePngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytes || bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIG.length; i++) if (bytes[i] !== PNG_SIG[i]) return null;
  // IHDR 必须是第一个 chunk：长度(4) + "IHDR"(4) + width(4 BE) + height(4 BE)
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

export type PngInput = Uint8Array | { bytes: Uint8Array; size?: number };

function toPngImages(pngs: readonly PngInput[]): PngImage[] {
  if (!pngs.length) throw new Error("icon-pack: no PNG images");
  const images = pngs.map((input) => {
    const bytes = input instanceof Uint8Array ? input : input.bytes;
    const size = parsePngSize(bytes);
    if (!size) throw new Error("icon-pack: invalid PNG bytes");
    return { bytes, ...size };
  });
  // 按边长升序、同尺寸去重（后者胜，允许调用方覆盖）
  const bySize = new Map<number, PngImage>();
  for (const img of images) bySize.set(Math.max(img.width, img.height), img);
  return [...bySize.values()].sort((a, b) => a.width - b.width);
}

/** 组装 Windows .ico（PNG 压缩条目，Vista+ 支持；256 边长目录字节记 0）。 */
export function buildIco(pngs: readonly PngInput[]): Uint8Array<ArrayBuffer> {
  const images = toPngImages(pngs);
  for (const img of images) {
    if (img.width > 256 || img.height > 256) throw new Error("icon-pack: ICO entry exceeds 256px");
  }
  const headerSize = 6 + images.length * 16;
  const total = headerSize + images.reduce((s, i) => s + i.bytes.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type: icon
  view.setUint16(4, images.length, true);
  let offset = headerSize;
  images.forEach((img, i) => {
    const p = 6 + i * 16;
    out[p] = img.width >= 256 ? 0 : img.width;
    out[p + 1] = img.height >= 256 ? 0 : img.height;
    out[p + 2] = 0; // palette count
    out[p + 3] = 0; // reserved
    view.setUint16(p + 4, 1, true); // color planes
    view.setUint16(p + 6, 32, true); // bits per pixel
    view.setUint32(p + 8, img.bytes.length, true);
    view.setUint32(p + 12, offset, true);
    out.set(img.bytes, offset);
    offset += img.bytes.length;
  });
  return out;
}

// ICNS PNG 条目类型（边长 → OSType）
const ICNS_TYPES: Record<number, string> = {
  16: "icp4", 32: "icp5", 64: "icp6", 128: "ic07", 256: "ic08", 512: "ic09", 1024: "ic10",
};

/** 组装 macOS .icns（仅 PNG 条目；不支持的边长抛错，不静默丢图）。 */
export function buildIcns(pngs: readonly PngInput[]): Uint8Array<ArrayBuffer> {
  const images = toPngImages(pngs);
  for (const img of images) {
    if (img.width !== img.height || !ICNS_TYPES[img.width]) {
      throw new Error(`icon-pack: ICNS unsupported size ${img.width}x${img.height}`);
    }
  }
  const total = 8 + images.reduce((s, i) => s + 8 + i.bytes.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set([0x69, 0x63, 0x6e, 0x73], 0); // "icns"
  view.setUint32(4, total);
  let offset = 8;
  for (const img of images) {
    const type = ICNS_TYPES[img.width];
    for (let i = 0; i < 4; i++) out[offset + i] = type.charCodeAt(i);
    view.setUint32(offset + 4, 8 + img.bytes.length);
    out.set(img.bytes, offset + 8);
    offset += 8 + img.bytes.length;
  }
  return out;
}

function safeIconFileName(name?: string): string {
  // 只允许裸文件名，杜绝把路径/引号注入生成脚本
  return name && /^[A-Za-z0-9][A-Za-z0-9._-]*\.ico$/i.test(name) ? name : "dsh-bootscreen.ico";
}

export interface IconScriptOptions { iconFileName?: string }

/**
 * Windows 一键脚本（PowerShell）：弹窗选快捷方式 → 备份 → 改图标 → 刷新图标缓存。
 * 脚本由用户下载后手动运行；本插件不执行它、不静默改桌面。
 */
export function buildWindowsIconScript(options: IconScriptOptions = {}): string {
  const icon = safeIconFileName(options.iconFileName);
  return [
    "# DSH BootScreen（DSH天幕）桌面图标一键脚本（Windows）",
    "# 作用：把你选定的一个桌面快捷方式（.lnk）图标换成天幕图标。",
    "# 风险说明：本脚本会修改该快捷方式文件；杀毒软件可能拦截脚本运行；",
    "#   若被执行策略拦截，可右键选择「使用 PowerShell 运行」，或先手动改图标（右键快捷方式 -> 属性 -> 更改图标）。",
    "# 安全边界：只动你弹窗选中的那一个快捷方式；改前自动备份为同名 .dsh-bootscreen.bak；",
    "#   不联网、不提权、不改注册表。恢复请运行同目录的恢复脚本。",
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    `$iconPath = Join-Path $PSScriptRoot '${icon}'`,
    "if (-not (Test-Path -LiteralPath $iconPath)) {",
    "  [System.Windows.Forms.MessageBox]::Show('未找到图标文件，请把 .ico 与本脚本放在同一目录。', 'DSH天幕') | Out-Null",
    "  exit 1",
    "}",
    "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
    "$dialog.Title = '选择要更换图标的桌面快捷方式'",
    "$dialog.Filter = '快捷方式 (*.lnk)|*.lnk'",
    "$dialog.InitialDirectory = [Environment]::GetFolderPath('Desktop')",
    "if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }",
    "$shortcutPath = $dialog.FileName",
    "# 备份：已有备份时不覆盖，保留最早的原样",
    "$backupPath = $shortcutPath + '.dsh-bootscreen.bak'",
    "if (-not (Test-Path -LiteralPath $backupPath)) {",
    "  Copy-Item -LiteralPath $shortcutPath -Destination $backupPath",
    "}",
    "$shell = New-Object -ComObject WScript.Shell",
    "$shortcut = $shell.CreateShortcut($shortcutPath)",
    "$shortcut.IconLocation = $iconPath + ',0'",
    "$shortcut.Save()",
    "# 刷新 Windows 图标缓存（不重启资源管理器）",
    "Start-Process -FilePath 'ie4uinit.exe' -ArgumentList '-show' -WindowStyle Hidden",
    "[System.Windows.Forms.MessageBox]::Show('图标已更换。原快捷方式已备份，恢复请运行恢复脚本。', 'DSH天幕') | Out-Null",
    "",
  ].join("\r\n");
}

/** Windows 恢复脚本：弹窗选快捷方式 → 用 .dsh-bootscreen.bak 备份还原 → 刷新缓存。 */
export function buildWindowsIconRestoreScript(): string {
  return [
    "# DSH BootScreen（DSH天幕）桌面图标恢复脚本（Windows）",
    "# 作用：把一键脚本改过的快捷方式还原为备份的原样。",
    "# 风险说明：只覆盖你弹窗选中的那一个快捷方式；找不到备份时不做任何修改。",
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
    "$dialog.Title = '选择要恢复图标的桌面快捷方式'",
    "$dialog.Filter = '快捷方式 (*.lnk)|*.lnk'",
    "$dialog.InitialDirectory = [Environment]::GetFolderPath('Desktop')",
    "if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }",
    "$shortcutPath = $dialog.FileName",
    "$backupPath = $shortcutPath + '.dsh-bootscreen.bak'",
    "if (-not (Test-Path -LiteralPath $backupPath)) {",
    "  [System.Windows.Forms.MessageBox]::Show('未找到备份文件，未做任何修改。', 'DSH天幕') | Out-Null",
    "  exit 1",
    "}",
    "Copy-Item -LiteralPath $backupPath -Destination $shortcutPath -Force",
    "# 刷新 Windows 图标缓存（不重启资源管理器）",
    "Start-Process -FilePath 'ie4uinit.exe' -ArgumentList '-show' -WindowStyle Hidden",
    "[System.Windows.Forms.MessageBox]::Show('已恢复原快捷方式。备份文件保留，可手动删除。', 'DSH天幕') | Out-Null",
    "",
  ].join("\r\n");
}

/** 别名（client 设置页按此名引用）。 */
export const windowsIconScript = buildWindowsIconScript;
export const windowsRestoreScript = buildWindowsIconRestoreScript;
