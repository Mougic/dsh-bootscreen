// host-settings.ts — 官方设置弹窗内导航注入「天幕」项（DOM 注入，失败回退悬浮入口）。
// 原则（仿 PromptBox dom.ts）：只探测、失败返 null、绝不抛错打断页面；候选歧义宁可不注入。
// 候选发现：可见「设置/Settings」按钮左下区域三重限定（可见 + 按钮语义 + 左下象限）；
// 弹窗打开后找导航容器（role=menu/tablist/listbox 或同级按钮组）克隆同级骨架插入图标+文字，
// data-dsh-bootscreen="settings-item" 防重复；MutationObserver 节流补注入，上限 20 次/分钟；卸载移除。
// A9：候选规则仍是无真机 DOM 证据的保守猜测——在拿到用户真机探测结果（设置页「复制入口探测
// 结果」）前不收紧/不放宽选择器，避免凭臆测把能注入的改坏或把歧义注入放进来。待真机校准。
import { canopyIconSvg } from "./icon.ts";

export type HostSettingsStatus = "injected" | "not-found";

export interface CandidateInfo {
  tag: string;
  role: string;
  textLen: number;
  ariaLen: number;
  quadrant: string;
  score: number;
}

export interface ProbeResult {
  status: HostSettingsStatus;
  settingsButtonFound: boolean;
  navFound: boolean;
  ambiguous: boolean;
  reinjectCapped: boolean;
  candidates: CandidateInfo[]; // 脱敏：只有标签/role/文本长度/象限/分数，不含页面内容
}

export interface HostSettingsHandle {
  dispose(): void;
  probe(): ProbeResult;
  status(): HostSettingsStatus;
}

/* ---------- 纯函数（便于单测，整合方补测试） ---------- */

export interface RectLike { left: number; top: number; width: number; height: number }

/** 纯函数：rect 中心所在象限，如 "bottom-left" / "top-right" / "center"。 */
export function quadrantOf(r: RectLike, vw: number, vh: number): string {
  if (vw <= 0 || vh <= 0) return "unknown";
  const cx = (r.left + r.width / 2) / vw;
  const cy = (r.top + r.height / 2) / vh;
  const x = cx < 1 / 3 ? "left" : cx > 2 / 3 ? "right" : "center";
  const y = cy < 1 / 3 ? "top" : cy > 2 / 3 ? "bottom" : "middle";
  return `${y}-${x}`;
}

/** 纯函数：左下区域判定（左 1/3 + 下 1/3，官方设置按钮所在区）。 */
export function isBottomLeft(r: RectLike, vw: number, vh: number): boolean {
  return quadrantOf(r, vw, vh) === "bottom-left";
}

export interface CandidateInput {
  text: string;
  ariaLabel: string;
  role: string;
  tag: string;
  rect: RectLike;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
}

const SETTINGS_WORDS = ["设置", "settings"];

/** 纯函数：设置按钮候选评分。不可见/非按钮语义/文案不匹配直接 0 分（淘汰）。 */
export function scoreSettingsCandidate(c: CandidateInput): number {
  if (!c.visible || c.rect.width <= 0 || c.rect.height <= 0) return 0;
  const tag = c.tag.toLowerCase();
  const isButton = tag === "button" || tag === "a" || c.role === "button" || c.role === "menuitem" || c.role === "tab";
  if (!isButton) return 0;
  const text = c.text.trim().toLowerCase();
  const aria = c.ariaLabel.trim().toLowerCase();
  let score = 0;
  if (SETTINGS_WORDS.includes(text)) score += 50;
  else if (SETTINGS_WORDS.some((w) => text.includes(w)) && text.length <= 12) score += 25;
  if (SETTINGS_WORDS.includes(aria)) score += 50;
  else if (SETTINGS_WORDS.some((w) => aria.includes(w)) && aria.length <= 20) score += 25;
  if (score === 0) return 0;
  if (isBottomLeft(c.rect, c.viewportWidth, c.viewportHeight)) score += 30;
  else if (quadrantOf(c.rect, c.viewportWidth, c.viewportHeight).startsWith("bottom")) score += 10;
  if (tag === "button") score += 5;
  return score;
}

/** 纯函数：从评分列表挑唯一胜者；前两名接近（差 ≤10）视为歧义返回 -1（宁可不注入）。 */
export function pickUnambiguous(scores: number[], minScore = 40): number {
  let best = -1;
  let bestScore = 0;
  let second = 0;
  scores.forEach((s, i) => {
    if (s > bestScore) { second = bestScore; bestScore = s; best = i; }
    else if (s > second) second = s;
  });
  if (best < 0 || bestScore < minScore) return -1;
  if (second > 0 && bestScore - second <= 10) return -1;
  return best;
}

/** 纯函数：补注入限速——滚动窗口内次数是否已达上限。 */
export function reinjectCapped(attempts: number[], now: number, limit = 20, windowMs = 60_000): boolean {
  return attempts.filter((t) => now - t < windowMs).length >= limit;
}

/* ---------- DOM 注入 ---------- */

function isVisible(el: Element): boolean {
  try {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    let node: Element | null = el;
    while (node && node !== document.documentElement) {
      const s = getComputedStyle(node as HTMLElement);
      if (s.display === "none" || s.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  } catch { return false; }
}

function isOwn(el: Element): boolean {
  try { return !!el.closest("[data-dsh-bootscreen]"); } catch { return false; }
}

interface NavTarget { container: Element; template: Element; score: number }

function navItems(container: Element): Element[] {
  const sel = ":scope > button, :scope > a, :scope > [role='menuitem'], :scope > [role='tab'], :scope > [role='option'], :scope > li";
  try {
    return Array.from(container.querySelectorAll(sel)).filter((el) => !isOwn(el) && (el.textContent || "").trim().length > 0);
  } catch { return []; }
}

/** 在可见弹窗内找导航容器；多个候选分不出胜负返回 null（歧义不注入）。 */
function findNavTarget(): { target: NavTarget | null; ambiguous: boolean } {
  const dialogs = Array.from(document.querySelectorAll("[role='dialog'], [aria-modal='true']"))
    .filter((el) => !isOwn(el) && isVisible(el));
  const targets: NavTarget[] = [];
  for (const dialog of dialogs) {
    const label = `${dialog.getAttribute("aria-label") || ""} ${dialog.getAttribute("aria-labelledby") ? "" : ""}`.toLowerCase();
    const dialogIsSettings = SETTINGS_WORDS.some((w) => label.includes(w));
    const containers: Element[] = [];
    try {
      containers.push(...Array.from(dialog.querySelectorAll("[role='menu'], [role='tablist'], [role='listbox'], nav")));
      // 同级按钮组：直接子级 ≥3 个按钮/链接的容器
      for (const el of Array.from(dialog.querySelectorAll("div, ul, aside"))) {
        const kids = Array.from(el.children).filter(
          (k) => ["BUTTON", "A", "LI"].includes(k.tagName) && (k.textContent || "").trim().length > 0,
        );
        if (kids.length >= 3) containers.push(el);
      }
    } catch { /* ignore */ }
    for (const container of containers) {
      if (isOwn(container) || !isVisible(container)) continue;
      const items = navItems(container);
      if (items.length < 2) continue;
      let score = items.length * 2;
      const role = container.getAttribute("role") || "";
      if (["menu", "tablist", "listbox"].includes(role)) score += 20;
      if (dialogIsSettings) score += 30;
      // 导航通常在弹窗左侧：容器左缘靠左加分
      const dr = dialog.getBoundingClientRect();
      const cr = container.getBoundingClientRect();
      if (dr.width > 0 && cr.left - dr.left < dr.width / 3) score += 10;
      targets.push({ container, template: items[items.length - 1], score });
    }
  }
  if (!targets.length) return { target: null, ambiguous: false };
  // 同一容器去重（取最高分）
  const byContainer = new Map<Element, NavTarget>();
  for (const t of targets) {
    const prev = byContainer.get(t.container);
    if (!prev || t.score > prev.score) byContainer.set(t.container, t);
  }
  const uniq = [...byContainer.values()].sort((a, b) => b.score - a.score);
  if (uniq.length > 1 && uniq[0].score - uniq[1].score <= 10) return { target: null, ambiguous: true };
  return { target: uniq[0], ambiguous: false };
}

export function installHostSettingsEntry(opts: {
  label: string;
  onOpen: () => void;
  onStatus?: (status: HostSettingsStatus) => void;
}): HostSettingsHandle {
  let status: HostSettingsStatus = "not-found";
  let disposed = false;
  let observer: MutationObserver | null = null;
  let throttleTimer: ReturnType<typeof setTimeout> | null = null;
  const attempts: number[] = [];
  let lastProbe: ProbeResult = {
    status, settingsButtonFound: false, navFound: false, ambiguous: false, reinjectCapped: false, candidates: [],
  };

  const setStatus = (s: HostSettingsStatus) => {
    if (s === status) return;
    status = s;
    try { opts.onStatus?.(s); } catch { /* ignore */ }
  };

  const scanCandidates = (): { infos: CandidateInfo[]; bestFound: boolean; ambiguous: boolean } => {
    const infos: CandidateInfo[] = [];
    try {
      const els = Array.from(document.querySelectorAll("button, a, [role='button']")).slice(0, 400);
      for (const el of els) {
        if (isOwn(el)) continue;
        const rect = el.getBoundingClientRect();
        const input: CandidateInput = {
          text: (el.textContent || "").trim().slice(0, 40),
          ariaLabel: el.getAttribute("aria-label") || "",
          role: el.getAttribute("role") || "",
          tag: el.tagName,
          rect,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          visible: isVisible(el),
        };
        const score = scoreSettingsCandidate(input);
        if (score <= 0) continue;
        infos.push({
          tag: el.tagName.toLowerCase(),
          role: input.role,
          textLen: input.text.length,
          ariaLen: input.ariaLabel.length,
          quadrant: quadrantOf(rect, window.innerWidth, window.innerHeight),
          score,
        });
      }
    } catch { /* ignore */ }
    const scores = infos.map((i) => i.score);
    const pick = pickUnambiguous(scores);
    const ambiguous = scores.some((s) => s >= 40) && pick < 0;
    return { infos: infos.slice(0, 10), bestFound: pick >= 0, ambiguous };
  };

  const tryInject = () => {
    if (disposed) return;
    try {
      const existing = document.querySelector("[data-dsh-bootscreen='settings-item']");
      const scan = scanCandidates();
      if (existing && isVisible(existing)) {
        lastProbe = { status: "injected", settingsButtonFound: scan.bestFound, navFound: true, ambiguous: false, reinjectCapped: false, candidates: scan.infos };
        setStatus("injected");
        return;
      }
      if (existing) existing.remove(); // 残留但不可见（弹窗已关/被抹）：清掉等下次
      const { target, ambiguous } = findNavTarget();
      const capped = reinjectCapped(attempts, Date.now());
      lastProbe = {
        status,
        settingsButtonFound: scan.bestFound,
        navFound: !!target,
        ambiguous: ambiguous || scan.ambiguous,
        reinjectCapped: capped,
        candidates: scan.infos,
      };
      // 弹窗未打开（无导航容器）不降级：注入成功过即证明能力可用，auto 档保持隐藏悬浮按钮；
      // 弹窗打开却歧义/超限注入不了，才回退 not-found。
      if (!target && !ambiguous) return;
      if (!target || capped) { lastProbe.status = "not-found"; setStatus("not-found"); return; }
      // 候选歧义（多个设置按钮分不出）且弹窗无设置语义时宁可不注入；
      // 弹窗导航本身明确（target 唯一）时以导航为准，不被按钮歧义挡住。
      attempts.push(Date.now());
      const item = target.template.cloneNode(true) as HTMLElement;
      item.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
      item.removeAttribute("id");
      item.removeAttribute("aria-selected");
      item.removeAttribute("aria-current");
      item.setAttribute("data-dsh-bootscreen", "settings-item");
      if (item.tagName === "A") item.removeAttribute("href");
      if (item.tagName === "BUTTON") item.setAttribute("type", "button");
      item.innerHTML =
        `<span style="display:inline-flex;align-items:center;gap:8px">${canopyIconSvg(18, "mono")}<span></span></span>`;
      const labelSpan = item.querySelector("span > span") as HTMLElement | null;
      if (labelSpan) labelSpan.textContent = opts.label;
      item.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { opts.onOpen(); } catch { /* ignore */ }
      }, true);
      target.container.appendChild(item);
      lastProbe = { ...lastProbe, status: "injected", navFound: true };
      setStatus("injected");
    } catch {
      setStatus("not-found"); // 注入异常即停走回退，绝不影响启动层与宿主
    }
  };

  const schedule = () => {
    if (disposed || throttleTimer) return;
    throttleTimer = setTimeout(() => { throttleTimer = null; tryInject(); }, 300); // 节流合并
  };

  try {
    tryInject();
    observer = new MutationObserver(schedule);
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    // 宿主晚渲染兜底重试几次（之后靠 observer）
    [600, 1800, 4000].forEach((ms) => setTimeout(() => { if (!disposed) tryInject(); }, ms));
  } catch { setStatus("not-found"); }

  return {
    dispose() {
      disposed = true;
      try { observer?.disconnect(); } catch { /* ignore */ }
      if (throttleTimer) clearTimeout(throttleTimer);
      try { document.querySelector("[data-dsh-bootscreen='settings-item']")?.remove(); } catch { /* ignore */ }
    },
    probe: () => ({ ...lastProbe, status }),
    status: () => status,
  };
}
