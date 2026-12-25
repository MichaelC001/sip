/**
 * [INPUT]: 播放器、字幕浮层和悬停开关。
 * [OUTPUT]: 鼠标停留半秒暂停。只恢复这一次由悬停暂停的播放。
 * [POS]: 事件绑定在稳定浮层上。换句和译文回填不会重新开始计时。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function captionHover(root: HTMLElement, video: HTMLVideoElement, enabled: () => boolean) {
  let timer = 0;
  let owned = false;
  function cancel() {
    clearTimeout(timer);
    owned = false;
  }
  function enter(e: PointerEvent) {
    if (!e.isTrusted || e.pointerType !== "mouse" || !enabled() || video.paused) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (enabled() && !video.paused && !video.ended && root.isConnected && root.childElementCount > 0) {
        owned = true;
        video.pause();
      }
    }, 500);
  }
  function leave() {
    const resume = owned && video.paused && !video.ended && !document.hidden && video.isConnected;
    cancel();
    if (resume) void video.play().catch(() => {});
  }
  root.addEventListener("pointerenter", enter);
  root.addEventListener("pointerleave", leave);
  root.addEventListener("pointerdown", cancel, true);
  video.addEventListener("play", cancel);
  video.addEventListener("seeking", cancel);
  document.addEventListener("visibilitychange", cancel);
  return {
    leave, cancel,
    dispose() {
      cancel();
      root.removeEventListener("pointerenter", enter);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointerdown", cancel, true);
      video.removeEventListener("play", cancel);
      video.removeEventListener("seeking", cancel);
      document.removeEventListener("visibilitychange", cancel);
    },
  };
}
