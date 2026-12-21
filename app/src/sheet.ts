/**
 * Lets the info panel on narrow screens be dragged to any height, so the map
 * stays visible behind it. The chosen height carries over to the next spot.
 */

import { el } from "./dom";

const TAP = 6; // pixels of movement that still count as a tap

export function makeDraggable(sheet: HTMLElement, isWide: () => boolean, topLimit: () => number) {
  let chosen: number | null = null;
  let drag: { y: number; height: number; moved: boolean } | null = null;

  /** Small enough to clear the map, but never hiding whether the land is private. */
  const smallest = () => {
    const header = sheet.querySelector("header")?.offsetHeight ?? 0;
    const first = sheet.querySelector<HTMLElement>("header + *")?.offsetHeight ?? 0;
    return header + first + parseFloat(getComputedStyle(sheet).paddingBottom);
  };
  const apply = () => {
    if (chosen === null) return sheet.style.removeProperty("--sheet");
    const height = Math.max(smallest(), Math.min(chosen, innerHeight - topLimit()));
    sheet.style.setProperty("--sheet", `${height}px`);
  };
  const start = (y: number) => {
    drag = { y, height: sheet.offsetHeight, moved: false };
  };
  const move = (y: number) => {
    if (!drag) return;
    if (Math.abs(y - drag.y) > TAP) drag.moved = true;
    if (!drag.moved) return;
    chosen = drag.height + drag.y - y;
    apply();
  };
  const toggle = () => {
    chosen = sheet.offsetHeight > smallest() + TAP ? 0 : null;
    apply();
  };

  // The top strip drags with a finger or a mouse.
  sheet.addEventListener("pointerdown", (e) => {
    const target = e.target as Element;
    if (isWide() || e.button !== 0 || !target.closest("header") || target.closest(".close")) return;
    sheet.setPointerCapture(e.pointerId);
    start(e.clientY);
  });
  sheet.addEventListener("pointermove", (e) => {
    if (sheet.hasPointerCapture(e.pointerId)) move(e.clientY);
  });
  sheet.addEventListener("pointerup", (e) => {
    if (!sheet.hasPointerCapture(e.pointerId)) return;
    if (drag && !drag.moved) toggle();
    drag = null;
  });
  sheet.addEventListener("pointercancel", () => (drag = null));

  // Below it, a finger scrolls the text, or pulls the panel down once the text is at its top.
  let touchY: number | null = null;
  sheet.addEventListener("touchstart", (e) => {
    const inHeader = (e.target as Element).closest("header");
    touchY = !isWide() && !inHeader && e.touches.length === 1 && sheet.scrollTop <= 0 ? e.touches[0].clientY : null;
  }, { passive: true });
  sheet.addEventListener("touchmove", (e) => {
    if (touchY === null) return;
    const y = e.touches[0].clientY;
    if (!drag) {
      if (y <= touchY) {
        touchY = null; // moving up: leave it to scroll
        return;
      }
      start(touchY);
    }
    e.preventDefault();
    move(y);
  }, { passive: false });
  for (const type of ["touchend", "touchcancel"]) {
    sheet.addEventListener(type, () => {
      if (touchY !== null) drag = null;
      touchY = null;
    });
  }

  addEventListener("resize", apply);

  return {
    /** Call after the panel's contents change. */
    refit: apply,
    handle() {
      const button = el("button", { type: "button", className: "handle" });
      button.setAttribute("aria-label", "Shrink or expand this panel");
      // Taps are handled above; this is for the keyboard and screen readers.
      button.addEventListener("click", (e) => {
        if (e.detail === 0) toggle();
      });
      return button;
    },
  };
}
