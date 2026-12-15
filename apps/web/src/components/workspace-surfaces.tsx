"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./workspace-surfaces.module.css";



/** A native modal surface: showModal supplies Escape handling, focus containment and return focus. */
export function NativeSurface({
  id,
  title,
  description,
  children,
  kind = "sheet",
  initiallyOpen = false,
  returnTo,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
  kind?: "sheet" | "confirm";
  initiallyOpen?: boolean;
  returnTo?: { dialogId: string; focusId: string };
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (initiallyOpen && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [initiallyOpen]);

  return (
    <dialog
      ref={dialog}
      id={id}
      className={`${styles.surface} ${styles[kind]}`}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? [])]
          .filter((element) => element.getAttribute("aria-hidden") !== "true" && element.offsetParent !== null);
        if (!focusable.length) {
          event.preventDefault();
          dialog.current?.focus();
          return;
        }
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
      onClose={() => {
        if (!returnTo) return;
        const parent = document.getElementById(returnTo.dialogId);
        if (parent instanceof HTMLDialogElement && !parent.open) parent.showModal();
        document.getElementById(returnTo.focusId)?.focus();
      }}
    >
      <header className={styles.surfaceHead}>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
        </div>
        <button type="button" className={styles.close} aria-label={`Close ${title}`} onClick={() => dialog.current?.close()}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div className={styles.surfaceBody}>
        {description ? <p id={`${id}-description`} className={styles.description}>{description}</p> : null}
        {children}
      </div>
    </dialog>
  );
}

export function SurfaceTrigger({
  target,
  children,
  className,
  close,
  destructive = false,
  id,
}: {
  target: string;
  children: ReactNode;
  className?: string;
  close?: string;
  destructive?: boolean;
  id?: string;
}) {
  return (
    <button
      type="button"
      id={id}
      className={className ?? (destructive ? styles.dangerTrigger : styles.trigger)}
      onClick={(event) => {
        if (close) document.getElementById(close)?.closest("dialog")?.close();
        event.currentTarget.closest("details")?.removeAttribute("open");
        const dialog = document.getElementById(target);
        if (dialog instanceof HTMLDialogElement && !dialog.open) dialog.showModal();
        event.currentTarget.blur();
      }}
    >
      {children}
    </button>
  );
}

export function DisconnectDomainFlow({
  domainId,
  domainName,
  action,
}: {
  domainId: string;
  domainName: string;
  action: () => Promise<void>;
}) {
  const triggerId = "review-disconnect";
  const confirmationId = "disconnect-domain-confirmation";
  return (
    <>
      <SurfaceTrigger id={triggerId} target={confirmationId} close={domainId} destructive>Review disconnect</SurfaceTrigger>
      <NativeSurface
        id={confirmationId}
        title="Disconnect domain"
        kind="confirm"
        returnTo={{ dialogId: domainId, focusId: triggerId }}
      >
        <>
          <p className="workspaceSurfaceDanger">The site will return to its weareheadless address. The domain registration and any billing continue; disconnecting does not cancel them.</p>
          <form action={action}>
            <button className="workspaceSurfaceDangerButton" type="submit">Disconnect {domainName}</button>
          </form>
        </>
      </NativeSurface>
    </>
  );
}

export function WorkspaceSurfaces({
  site,
  conversation,
  dialogs,
}: {
  site: ReactNode;
  conversation: ReactNode;
  dialogs: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) dismiss();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);

  return (
    <>
      <div className={`${styles.pane} ${styles.sitePane}`}>{site}</div>
      <button ref={trigger} type="button" className="assistant-trigger" aria-expanded={open}
        aria-controls="editor-chat" onClick={() => setOpen(true)} style={open ? { display: "none" } : undefined}>
        <span className="dock-orb" aria-hidden="true" />Ask
      </button>
      <div id="editor-chat" role="dialog" aria-label="Website chat" inert={!open}
        className={`assistant-dock-panel ${styles.conversationPane}`} data-open={open || undefined}>
        <button ref={close} type="button" className="assistant-close" aria-label="Close chat" onClick={dismiss}>×</button>
        {conversation}
      </div>
      {dialogs}
    </>
  );
}

export function DeleteConfirmationForm({
  action,
  siteName,
}: {
  action: (formData: FormData) => Promise<void>;
  siteName: string;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const matches = value === siteName;

  return (
    <form
      ref={form}
      action={action}
      className={styles.confirmForm}
      onSubmit={(event) => {
        if (!matches) {
          event.preventDefault();
          setError(true);
          form.current?.querySelector("input")?.focus();
        }
      }}
    >
      <label>
        <span>Type <strong>{siteName}</strong> to confirm</span>
        <input
          name="confirm"
          autoComplete="off"
          required
          value={value}
          aria-invalid={error && !matches}
          aria-describedby="delete-name-error"
          onChange={(event) => {
            setValue(event.target.value);
            setError(false);
          }}
        />
      </label>
      <p id="delete-name-error" className={styles.fieldError} role="alert">{error && !matches ? "The name must match exactly. Nothing was deleted." : "This cannot be undone. An active plan must be cancelled before deletion."}</p>
      <button type="submit" className={styles.danger}>Delete site permanently</button>
    </form>
  );
}

export function CopyTextButton({ value, label = "record value" }: { value: string; label?: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      className={styles.copyButton}
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setStatus("copied");
          window.setTimeout(() => setStatus("idle"), 1800);
        } catch {
          setStatus("failed");
        }
      }}
    >
      {status === "copied" ? "Copied" : "Copy"}
      {status === "failed" ? <span role="status" className={styles.copyFailure}>Couldn&apos;t copy. Select and copy: <code>{value}</code></span> : null}
    </button>
  );
}

export function RestoreAction({ action }: { action: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "pending" | "returned" | "failed">("idle");
  return (
    <form
      action={async () => {
        setState("pending");
        try {
          await action();
          setState("returned");
        } catch {
          setState("failed");
        }
      }}
      className={styles.restoreAction}
    >
      {state === "returned" ? (
        <p role="status" className={styles.restoreDone}>Request finished. Check the conversation for its recorded outcome; this doesn&apos;t confirm the site changed.</p>
      ) : state === "failed" ? (
        <p role="alert" className={styles.restoreFailed}>The request didn&apos;t return normally. Check the conversation and site before retrying.</p>
      ) : (
        <button type="submit" className={styles.restoreButton} disabled={state === "pending"}>
          {state === "pending" ? "Restoring site…" : "Restore this version"}
        </button>
      )}
    </form>
  );
}
