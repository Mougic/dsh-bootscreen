// readiness-dom.ts — DOM 就绪信号（P0-1 / P0-9）
// 可见性真判定：rect 宽高 > 0、非 display:none / visibility:hidden（查自身与祖先）、
// 排除自有节点（data-dsh-bootscreen）；候选优先级 composer 语义优先，裸 textarea 须在下半屏；
// observer 回调 rAF 节流合并、命中断开、轮询退避。节点稳定 2 帧才报就绪。

/** 候选分层（数字越小越优先）：composer 语义 > 自定义 > textbox/contenteditable > main textarea > 裸 textarea。 */
export const COMPOSER_SELECTORS = ["[data-testid='composer']", "[data-testid=\"composer\"]"];
export const SEMANTIC_SELECTORS = ["[role='textbox']", "[contenteditable='true']", "[contenteditable='']", "main textarea"];
export const DEFAULT_SELECTORS = [...COMPOSER_SELECTORS, ...SEMANTIC_SELECTORS, "textarea"];

export interface RectLike { width: number; height: number; top: number; left: number }

/** 纯函数：rect 是否构成可见面积。 */
export function rectVisible(r: RectLike): boolean {
  return r.width > 0 && r.height > 0;
}

/** 纯函数：裸 textarea 只认下半屏（composer 通常贴底；搜索框/设置项在上半屏不误报）。 */
export function inLowerHalf(r: RectLike, viewportHeight: number): boolean {
  return viewportHeight > 0 && r.top + r.height / 2 >= viewportHeight / 2;
}

/** 纯函数：选择器分层。裸 textarea 最末层且需下半屏限定。 */
export function candidateTier(selector: string): number {
  const s = selector.trim();
  if (COMPOSER_SELECTORS.includes(s) || (s.includes("data-testid") && s.includes("composer"))) return 0;
  if (s === "textarea") return 4;
  if (SEMANTIC_SELECTORS.includes(s)) return 2;
  if (s.endsWith("textarea")) return 3;
  return 1; // 用户自定义选择器：仅次于 composer 语义
}

function isOwnNode(el: Element): boolean {
  try { return !!el.closest("[data-dsh-bootscreen]"); } catch { return false; }
}

/** 元素真可见：面积 > 0、自身与祖先非 display:none / visibility:hidden、非自有节点、非禁用。 */
export function isElementVisible(el: Element): boolean {
  try {
    if (isOwnNode(el)) return false;
    const rect = el.getBoundingClientRect();
    if (!rectVisible(rect)) return false;
    let node: Element | null = el;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node as HTMLElement);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      node = node.parentElement;
    }
    if ((el as HTMLTextAreaElement).disabled) return false;
    if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("aria-disabled") === "true") return false;
    return true;
  } catch { return false; }
}

function selectorReady(selector: string): boolean {
  try {
    const nodes = document.querySelectorAll(selector);
    for (const el of Array.from(nodes).slice(0, 20)) {
      if (!isElementVisible(el)) continue;
      if (candidateTier(selector) === 4) {
        // 裸 textarea 额外限定：下半屏，且不是只读展示框
        if ((el as HTMLTextAreaElement).readOnly) continue;
        if (!inLowerHalf(el.getBoundingClientRect(), window.innerHeight)) continue;
      }
      return true;
    }
    return false;
  } catch { return false; }
}

/** 按优先级分层判定：高层命中即就绪；低层（裸 textarea）带位置限定兜底。 */
export function domReadyNow(selectors: string[]): boolean {
  try {
    const ordered = [...new Set(selectors)].sort((a, b) => candidateTier(a) - candidateTier(b));
    return ordered.some((s) => selectorReady(s));
  } catch { return false; }
}

export function domHasContent(): boolean {
  try {
    if (!document.body) return false;
    for (const child of Array.from(document.body.children)) {
      if (child.hasAttribute("data-dsh-bootscreen")) continue;
      if ((child.textContent || "").trim().length > 0) return true;
      if (child.querySelector("textarea, [role='textbox'], [contenteditable]")) return true;
    }
    return false;
  } catch { return false; }
}

/** 订阅 DOM 就绪；回调只触发一次；返回取消函数。任何异常静默（靠中信号 + 兜底）。 */
export function subscribeDomReady(selectors: string[], onReady: () => void): () => void {
  let done = false;
  let stableFrames = 0;
  let observer: MutationObserver | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let raf = 0;
  let rafPending = false;
  let pollDelay = 250;

  const cleanup = () => {
    try { observer?.disconnect(); } catch { /* ignore */ }
    observer = null;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    rafPending = false;
  };
  const finish = () => {
    if (done) return;
    done = true;
    cleanup(); // 命中断开：观察者/轮询/rAF 全停
    try { onReady(); } catch { /* ignore */ }
  };
  const check = () => {
    rafPending = false;
    raf = 0;
    if (done) return;
    if (!domReadyNow(selectors)) { stableFrames = 0; return; }
    stableFrames += 1;
    if (stableFrames >= 2) { finish(); return; }
    scheduleCheck(); // 下一帧复核稳定性
  };
  const scheduleCheck = () => {
    if (done || rafPending) return; // rAF 节流合并：回调风暴只排一帧
    rafPending = true;
    raf = requestAnimationFrame(check);
  };
  const poll = () => {
    if (done) return;
    scheduleCheck();
    pollDelay = Math.min(pollDelay * 2, 2000); // 轮询退避 250→500→1000→2000
    pollTimer = setTimeout(poll, pollDelay);
  };

  try {
    observer = new MutationObserver(() => scheduleCheck());
    if (document.body) {
      observer.observe(document.body, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ["style", "class", "hidden", "aria-hidden", "disabled"],
      });
    }
  } catch { /* 观察失败靠轮询 */ }
  pollTimer = setTimeout(poll, pollDelay);
  scheduleCheck();
  return () => { done = true; cleanup(); };
}
