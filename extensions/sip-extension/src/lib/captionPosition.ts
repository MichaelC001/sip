/**
 * [INPUT]: 已挂载的播放器、稳定字幕容器和已保存的相对中心点。
 * [OUTPUT]: 拖动、边界约束与复位。换句时保留拖动中的位置。只在松手时写入设置。
 * [POS]: 换句只替换子节点。捕获和尺寸监听留在同一容器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings } from "./types.ts";
import { sendBgMessage } from "./storage.ts";

type Position = ExtSettings["captionPosition"];
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

export function captionPosition(root: HTMLElement, player: HTMLElement, initial: Position) {
  let position = initial;
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let swallow = false;
  let pending: Position = null;
  const listeners = new AbortController();
  const options = { signal: listeners.signal, capture: true };
  function layout(point = pending ?? position) {
    const w = player.clientWidth, h = player.clientHeight;
    if (!root.offsetHeight || !w || !h) return;
    const x = w - root.offsetWidth, y = h - root.offsetHeight;
    const left = point ? point.x * w - root.offsetWidth / 2 : x / 2;
    const top = point ? point.y * h - root.offsetHeight / 2 : y - Math.min(68, h * .19);
    root.style.left = clamp(left,x) + "px";
    root.style.top = clamp(top,y) + "px";
    root.style.bottom = "auto";
    root.style.transform = "none";
  }
  function save(next: Position) {
    const before = position;
    position = next;
    layout();
    void sendBgMessage<{ok:boolean}>({type:"SIP_SAVE_SETTINGS",patch:{captionPosition:next}})
      .catch(() => null).then(result => {
        if (!result?.ok && position === next) { position = before; layout(); }
      });
  }
  function end(e: PointerEvent) {
    if (!e.isTrusted || !drag || drag.id !== e.pointerId) return;
    const moved = drag.moved;
    drag = null;
    pending = null;
    delete root.dataset.dragging;
    if (!moved) return;
    e.stopPropagation();
    swallow = true;
    if (e.type === "pointerup") {
      save({
        x: clamp((root.offsetLeft + root.offsetWidth / 2) / player.clientWidth, 1),
        y: clamp((root.offsetTop + root.offsetHeight / 2) / player.clientHeight, 1),
      });
    } else layout();
  }
  root.addEventListener("pointerdown", e => {
    swallow = false;
    if (!e.isTrusted || !e.isPrimary || e.button || !(e.target instanceof Element) ||
        !e.target.closest(".sip-yt-box") || e.target.closest("input,button")) return;
    drag = { id:e.pointerId, x:e.clientX, y:e.clientY, left:root.offsetLeft, top:root.offsetTop, moved:false };
    e.stopPropagation();
  }, options);
  window.addEventListener("pointermove", e => {
    if (!e.isTrusted || !drag || drag.id !== e.pointerId || !e.buttons) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx,dy) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      root.setPointerCapture(e.pointerId);
      root.dataset.dragging = "true";
    }
    const rect = player.getBoundingClientRect();
    pending = {
      x: (drag.left + root.offsetWidth / 2) / player.clientWidth + dx / rect.width,
      y: (drag.top + root.offsetHeight / 2) / player.clientHeight + dy / rect.height,
    };
    layout();
    e.preventDefault();
    e.stopPropagation();
  }, { ...options, passive:false });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    window.addEventListener(name, end, options);
  root.addEventListener("click", e => {
    if (swallow && e.detail) { e.preventDefault(); e.stopImmediatePropagation(); swallow = false; }
  }, options);
  root.addEventListener("dblclick", e => {
    if (!e.isTrusted || !(e.target instanceof Element) || !e.target.closest(".sip-yt-box") || e.target.closest("input,.sip-yt-word")) return;
    e.stopPropagation();
    save(null);
  }, options);
  const observer = new ResizeObserver(() => layout());
  observer.observe(root);
  observer.observe(player);
  return {
    reflow() { layout(); },
    update(next: Position) { position = next; if (!drag) layout(); },
    reset() { save(null); },
    dispose() { listeners.abort(); observer.disconnect(); },
  };
}
