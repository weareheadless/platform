"use client";

/**
 * Reversible hiding of Today's optional notes. A hide is remembered in this browser only, keyed by
 * the note's id and revision, so a changed record shows again. It never changes a record: the note
 * says so, every hide can be undone, and "Show hidden" brings them back. Failures never get here.
 */
import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { Glyph } from "@/components/owner-preview/Shell";
import { hideKey, type TodayAlert } from "@/lib/owner-today";

const EVENT = "ow-today-hidden";

function read(storageKey: string): string {
  try {
    return window.localStorage.getItem(storageKey) ?? "[]";
  } catch {
    return "[]";
  }
}

function parse(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function write(storageKey: string, keys: string[]) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(keys));
  } catch {
    // Storage refused (private mode, quota): the hide lasts for this page only, which is still honest.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(callback: () => void) {
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

type Hidden = {
  hidden: Set<string>;
  showHidden: boolean;
  hide: (key: string, label: string) => void;
  restore: (key: string) => void;
};

const HiddenContext = createContext<Hidden | null>(null);

export function HiddenNotes({
  storageKey,
  known,
  children,
}: {
  storageKey: string;
  /** The keys on this page; a stored key for a note that is gone is not counted. */
  known: string[];
  children: ReactNode;
}) {
  // The server and the first client render show everything; the stored choice applies after.
  const raw = useSyncExternalStore(subscribe, () => read(storageKey), () => "[]");
  const [showHidden, setShowHidden] = useState(false);
  const [undo, setUndo] = useState<{ key: string; label: string } | null>(null);
  const hidden = useMemo(() => new Set(parse(raw).filter((key) => known.includes(key))), [raw, known]);

  const hide = useCallback(
    (key: string, label: string) => {
      write(storageKey, [...new Set([...parse(read(storageKey)), key])]);
      setUndo({ key, label });
    },
    [storageKey],
  );
  const restore = useCallback(
    (key: string) => {
      write(storageKey, parse(read(storageKey)).filter((item) => item !== key));
      setUndo((current) => (current?.key === key ? null : current));
    },
    [storageKey],
  );
  const value = useMemo(() => ({ hidden, showHidden, hide, restore }), [hidden, showHidden, hide, restore]);

  return (
    <HiddenContext.Provider value={value}>
      {children}
      {hidden.size ? (
        <p className="ow-hidden-bar">
          <span>
            {hidden.size} hidden on this device. Hiding changes nothing in your records.
          </span>
          <button type="button" className="ow-quiet" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? "Collapse hidden" : "Show hidden"}
          </button>
        </p>
      ) : null}
      <div className="ow-toast" role="status" aria-live="polite">
        {undo && hidden.has(undo.key) ? (
          <>
            <span>Hidden: {undo.label}</span>
            <button type="button" className="ow-quiet" onClick={() => restore(undo.key)}>
              Undo
            </button>
          </>
        ) : null}
      </div>
    </HiddenContext.Provider>
  );
}

const ICON: Record<TodayAlert["kind"], string> = {
  failure: "M12 8v5M12 16.5h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  coverage: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v4M12 15.5h.01",
  review: "M4 4h11l5 5v11H4zM15 4v5h5M8 13h8M8 17h5",
};

/**
 * One alert row. An optional note gets Hide, or Restore while it is hidden and shown; a failure
 * gets neither and stays on the page until its record changes.
 */
export function TodayAlertRow({ alert, lead = false }: { alert: TodayAlert; lead?: boolean }) {
  const context = useContext(HiddenContext);
  const key = hideKey(alert);
  const isHidden = Boolean(context?.hidden.has(key));
  if (isHidden && !context?.showHidden) return null;
  const canHide = alert.optional && alert.kind !== "failure" && context;
  return (
    <li
      className={`ow-alert ow-alert-${alert.kind}${lead ? " ow-alert-lead" : ""}${isHidden ? " ow-is-hidden" : ""}`}
    >
      <span className="ow-alert-icon">
        <Glyph d={ICON[alert.kind]} />
      </span>
      <div className="ow-alert-text">
        <p className="ow-alert-title">{alert.title}</p>
        <p className="ow-alert-detail">{alert.detail}</p>
        {alert.meta ? <p className="ow-alert-meta">{alert.meta}</p> : null}
      </div>
      <div className="ow-alert-end">
        {alert.href ? (
          <Link href={alert.href} className="ow-link">
            {alert.actionLabel ?? "Open"} <span aria-hidden="true">↗</span>
          </Link>
        ) : null}
        {canHide && isHidden ? (
          <button type="button" className="ow-quiet" onClick={() => context.restore(key)}>
            Restore
          </button>
        ) : null}
        {canHide && !isHidden ? (
          <button type="button" className="ow-quiet" onClick={() => context.hide(key, alert.title)} aria-label={`Hide: ${alert.title}`}>
            Hide
          </button>
        ) : null}
      </div>
    </li>
  );
}
