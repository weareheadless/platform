"use client";

import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

const EVENT = "ow-marketing-finding-hidden";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

export function isFindingHidden(storage: Pick<Storage, "getItem">, storageKey: string) {
  try {
    return storage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

export function setFindingHidden(storage: Storage, storageKey: string, hidden: boolean) {
  try {
    if (hidden) storage.setItem(storageKey, "1");
    else storage.removeItem(storageKey);
    return hidden === (storage.getItem(storageKey) === "1");
  } catch {
    return false;
  }
}

function read(storageKey: string) {
  try {
    return isFindingHidden(window.localStorage, storageKey);
  } catch {
    return false;
  }
}

export function FeaturedFindingDisclosure({ storageKey, evidenceLink, children }: {
  storageKey: string; evidenceLink: ReactNode; children: ReactNode;
}) {
  // Match the server during hydration, then apply the current browser's choice.
  const stored = useSyncExternalStore(subscribe, () => read(storageKey), () => false);
  const [showHidden, setShowHidden] = useState(false);
  const [undo, setUndo] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const primary = useRef<HTMLButtonElement>(null);
  const hidden = stored && !storageFailed;

  function change(next: boolean) {
    let saved = false;
    try {
      saved = setFindingHidden(window.localStorage, storageKey, next);
    } catch {
      // Even accessing localStorage can throw.
    }
    window.dispatchEvent(new Event(EVENT));
    setStorageFailed(!saved);
    setShowHidden(false);
    setUndo(saved && next);
    if (!next) primary.current?.focus();
  }

  return (
    <>
      {!hidden || showHidden ? children : null}
      <div className="mk-links">
        {evidenceLink}
        <button
          ref={primary}
          type="button"
          className="ow-quiet"
          aria-pressed={hidden ? showHidden : undefined}
          onClick={() => hidden ? setShowHidden(!showHidden) : change(true)}
        >
          {hidden ? showHidden ? "Collapse hidden" : "Show hidden" : "Hide"}
        </button>
        {hidden && showHidden ? <button type="button" className="ow-quiet" onClick={() => change(false)}>Restore</button> : null}
      </div>
      <div role="status">
        {hidden ? <p className="mk-meta">Finding hidden on this device. Hiding changes nothing in your records.</p> : null}
        {storageFailed ? <p className="mk-meta">This browser couldn’t save the preference. The finding is shown.</p> : null}
      </div>
      {hidden && undo ? <button type="button" className="ow-quiet" onClick={() => change(false)}>Undo</button> : null}
    </>
  );
}
