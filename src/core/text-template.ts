// text-template.ts — 展示文字变量（纯逻辑，本地生成不联网）
// 支持 {{date}} {{time}} {{weekday}} {{greeting}}；未知变量原样保留（不静默吞字）。
export type TemplateLang = "zh-CN" | "en";

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEKDAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 时段问候语（本地时间）：凌晨/早上/上午/中午/下午/晚上/夜深。 */
export function greetingFor(hour: number, lang: TemplateLang): string {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (lang === "en") {
    if (h < 5) return "Up late";
    if (h < 9) return "Good morning";
    if (h < 12) return "Good morning";
    if (h < 14) return "Good midday";
    if (h < 18) return "Good afternoon";
    if (h < 23) return "Good evening";
    return "Good night";
  }
  if (h < 5) return "夜深了";
  if (h < 9) return "早上好";
  if (h < 12) return "上午好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  if (h < 23) return "晚上好";
  return "夜深了";
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 展开文字变量；date/time/weekday/greeting 全部由传入 Date 本地生成。 */
export function renderTextTemplate(content: string, now: Date, lang: TemplateLang): string {
  if (!content || !content.includes("{{")) return content;
  const values: Record<string, string> = {
    date: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
    weekday: (lang === "en" ? WEEKDAY_EN : WEEKDAY_ZH)[now.getDay()],
    greeting: greetingFor(now.getHours(), lang),
  };
  return content.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (whole, name: string) =>
    name in values ? values[name] : whole);
}
