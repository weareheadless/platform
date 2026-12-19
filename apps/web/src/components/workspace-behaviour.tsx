"use client";

import { useEffect } from "react";

/** Native disclosure navigation keeps its no-JS fallback, with predictable dismissal. */
export function WorkspaceBehaviour() {
  useEffect(() => {
    const menus = "details.workspace-context, details.rail-more, details.mobile-sections, details.filters-more";
    const outside = (event: PointerEvent) => {
      document.querySelectorAll<HTMLDetailsElement>(`${menus}`).forEach(menu => {
        if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const open = [...document.querySelectorAll<HTMLDetailsElement>(menus)].filter(menu => menu.open);
      open.reverse().forEach(menu => {
        menu.open = false;
        menu.querySelector<HTMLElement>("summary")?.focus();
      });
    };
    const select = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest("a");
      const menu = link?.closest<HTMLDetailsElement>(menus);
      if (menu) menu.open = false;
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    document.addEventListener("click", select);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("click", select);
    };
  }, []);
  return null;
}
