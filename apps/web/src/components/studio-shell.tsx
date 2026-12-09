"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The public site's actual character, not a second approximation of its animation.
 * The island owns its timeline, resize observer and teardown.
 */
export function StudioShell({ children }: { children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  const [motionEnabled, setMotionEnabled] = useState(true);
  useEffect(() => {
    let generation = 0;
    let destroy: (() => void) | undefined;
    const host = root.current;
    if (!host) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const desktop = window.matchMedia("(min-width: 1001px) and (hover: hover)");
    const source = "/studio-character.js";
    const sync = () => {
      const current = ++generation;
      destroy?.();
      destroy = undefined;
      if (!motionEnabled || reduced.matches || !desktop.matches) return;
      void import(/* webpackIgnore: true */ source).then(({ mountEgg }) => {
        if (current === generation) destroy = mountEgg(host);
      }).catch(() => {
        // Navigation remains fully functional if the optional character cannot load.
      });
    };
    sync();
    reduced.addEventListener("change", sync);
    desktop.addEventListener("change", sync);
    return () => {
      generation += 1;
      reduced.removeEventListener("change", sync);
      desktop.removeEventListener("change", sync);
      destroy?.();
    };
  }, [motionEnabled]);

  return (
    <aside ref={root} className="rail studio-dock" data-studio-nav
      data-studio-egg-frame="/brand/brand-mark-frame.png"
      data-studio-egg-figure="/brand/brand-mark-figure.png">
      {children}
      <button type="button" className="character-motion-toggle"
        aria-label={motionEnabled ? "Pause studio character" : "Resume studio character"}
        title={motionEnabled ? "Pause studio character" : "Resume studio character"}
        onClick={() => setMotionEnabled(enabled => !enabled)}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          {motionEnabled ? <><rect x="4" y="3" width="2" height="10" rx="1" /><rect x="10" y="3" width="2" height="10" rx="1" /></> : <path d="M5 3v10l8-5z" />}
        </svg>
      </button>
    </aside>
  );
}
