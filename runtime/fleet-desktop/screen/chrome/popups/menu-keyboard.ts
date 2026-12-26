import type { KeyboardEvent } from "react";

export function moveMenuFocus(
  event: KeyboardEvent<HTMLDivElement>,
  el: HTMLDivElement | null,
  menu: "more" | "tabs",
): void {
  if (!el) return;
  const selector = menu === "more"
    ? '.fc-menu-item:not(:disabled):not([aria-disabled="true"])'
    : ".fc-menu-item:not(:disabled)";
  const items = Array.from(el.querySelectorAll<HTMLElement>(selector));
  if (items.length === 0) return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const active = el.ownerDocument.activeElement as HTMLElement | null;
    const currentItem = menu === "more" && active && !items.includes(active)
      ? active.closest<HTMLElement>(".fc-menu-item")
      : active;
    const index = currentItem ? items.indexOf(currentItem) : -1;
    const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
    items[next]!.focus({ preventScroll: true });
  } else if (event.key === "Home") {
    event.preventDefault();
    items[0]!.focus({ preventScroll: true });
  } else if (event.key === "End") {
    event.preventDefault();
    items[items.length - 1]!.focus({ preventScroll: true });
  }
}
