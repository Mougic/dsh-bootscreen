// readiness-dom.ts — DOM 就绪信号：MutationObserver + 轮询双通道，节点稳定 2 帧才报就绪
export const DEFAULT_SELECTORS = [
  "textarea", "[role='textbox']", "[contenteditable='true']", "main textarea", "[data-testid='composer']",
];

export function domReadyNow(selectors: string[]): boolean {
  try {
    return selectors.some((s) => {
      try { const el = document.querySelector(s); return !!el && (el as HTMLElement).offsetParent !== null || !!el; }
      catch { return false; }
    });
  } catch { return false; }
}
export function domHasContent(): boolean {
  try { return !!document.body && document.body.children.length > 0 && (document.body.innerText || "").trim().length > 0; }
  catch { return false; }
}

/** 订阅 DOM 就绪；回调只触发一次；返回取消函数。任何异常静默（靠中信号+兜底）。 */
export function subscribeDomReady(selectors: string[], onReady: () => void): () => void {
  let done = false, stableFrames = 0, observer: MutationObserver | null = null, timer: any = null, raf = 0;
  const cleanup = () => {
    try { observer?.disconnect(); } catch { /* ignore */ }
    if (timer) clearInterval(timer);
    if (raf) cancelAnimationFrame(raf);
  };
  const check = () => {
    if (done) return;
    if (!domReadyNow(selectors)) { stableFrames = 0; return; }
    stableFrames += 1;
    if (stableFrames >= 2) { done = true; cleanup(); try { onReady(); } catch { /* ignore */ } return; }
    raf = requestAnimationFrame(check);
  };
  try { observer = new MutationObserver(() => check()); observer.observe(document.body, { childList: true, subtree: true }); }
  catch { /* 观察失败靠轮询 */ }
  timer = setInterval(check, 250);
  check();
  return () => { done = true; cleanup(); };
}
