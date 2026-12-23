// safety.ts — 安全参数解析（纯函数）。优先级：命令行 > 环境变量 > 用户配置。
// 注意：P0 host 只喂 env+config（命令行待真机验证 DSH CLI 对未知参数的容忍度，P2 再启用）；
// 本函数已支持 argv 层，启用时只需 host 传入 process.argv。
export interface SafetyInput {
  argv?: string[];
  env?: Record<string, string | undefined>;
  config?: { enabled?: boolean; safeMode?: boolean };
}
export interface SafetyDecision {
  mode: "enabled" | "disabled" | "safe";
  source: "argv" | "env" | "config" | "default";
}

export function parseSafety(input: SafetyInput): SafetyDecision {
  const argv = input.argv ?? [];
  if (argv.includes("--dsh-disable-bootscreen")) return { mode: "disabled", source: "argv" };
  if (argv.includes("--dsh-bootscreen-safe")) return { mode: "safe", source: "argv" };

  const raw = input.env?.DSH_BOOTSCREEN;
  if (raw !== undefined) {
    const v = String(raw).trim().toLowerCase();
    if (v === "0" || v === "false" || v === "off" || v === "no") return { mode: "disabled", source: "env" };
    if (v === "safe") return { mode: "safe", source: "env" };
    if (v === "1" || v === "true" || v === "on" || v === "yes") return { mode: "enabled", source: "env" };
    // 未知值不猜：落到配置层
  }
  if (input.config?.enabled === false) return { mode: "disabled", source: "config" };
  if (input.config?.safeMode === true) return { mode: "safe", source: "config" };
  if (input.config && (input.config.enabled !== undefined || input.config.safeMode !== undefined))
    return { mode: "enabled", source: "config" };
  return { mode: "enabled", source: "default" };
}
