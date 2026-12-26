"use client";

import { useEffect, useState } from "react";

import { Icon } from "@/components/icon";
import { encodeRouteQuery } from "@/lib/preview-route";

/**
 * The owner's site at the centre of the screen, or the change waiting for approval.
 *
 * With no preview and no loading placeholder the frame is the actual live public site, so the bar
 * says "Live site" over the site's own host. When a change is waiting (a sketch, a draft, or words
 * held for approval) the same window draws that private preview instead and labels it as a preview
 * that is not live.
 */
export type PreviewFrame = {
  src: string;
  /**
   * The prepared change or working copy this URL draws. It names the document, not the credential:
   * a poll that re-mints the frame's token leaves this alone, so the window stays still.
   */
  revision: string;
  /**
   * The workspace's own revision identity of the source being drawn, when there is one. It is the
   * name the frame's document carries as well, so the window and a picture the assistant took of
   * the same URL can be shown to be the same revision rather than assumed to be.
   */
  preparedRevision?: string | null;
  /** What the frame is: a held change awaiting release, or the site's live working copy. */
  kind?: "change" | "working";
  /** A working-copy host is its own origin, so its route is a path on that host. */
  label: string;
};

/**
 * The identity of the document in the frame. Only a change to this may move the iframe: a
 * different prepared change or a different live site. Conversation progress is deliberately not
 * part of it — a new step of text, a new message or a re-minted token is the same document.
 */
export function frameIdentity(
  showing: boolean,
  revision: string | null,
  origin: string,
  version: string,
): string {
  return showing && revision
    ? `change:${revision}`
    : `site:${origin}:${version}`;
}

/**
 * The frame's held URL. A running turn re-mints the access token every few seconds, so the URL
 * string changes while the document has not; holding the first URL for an identity is what keeps
 * the iframe still. A new identity is a new URL, and that is the one navigation it should make.
 */
export function holdFrame(
  previous: { identity: string; src: string } | null,
  next: { identity: string; src: string },
): { identity: string; src: string } {
  return previous && previous.identity === next.identity ? previous : next;
}

export function SiteFrame({
  url,
  version,
  working,
  actions,
  preview = null,
  placeholder = null,
  progress = null,
  loadingAllowed = true,
}: {
  url: string;
  version: string;
  working: boolean;
  actions?: React.ReactNode;
  preview?: PreviewFrame | null;
  /** Drawn in the window instead of the frame while the workspace or the change is coming up. */
  placeholder?: React.ReactNode;
  /** The real publish progress panel, above the site stage and below the toolbar. */
  progress?: React.ReactNode;
  loadingAllowed?: boolean;
}) {
  const [path, setPath] = useState("/");
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !document.querySelector("dialog[open], #editor-chat[data-open]")
      )
        setExpanded(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded]);
  const [phone, setPhone] = useState(false);
  const [flash, setFlash] = useState(false);
  const origin = new URL(url).origin;
  const showing = preview !== null;
  const workingCopy = preview?.kind === "working";
  const previewIsOwnOrigin = (() => {
    if (!preview) return false;
    try {
      return /(^|\.)weareheadless\.site$/i.test(new URL(preview.src).hostname);
    } catch {
      return false;
    }
  })();
  const host =
    showing && preview
      ? preview.src.replace(/^https?:\/\//, "").replace(/\/.*$/, "")
      : url.replace(/^https:\/\//, "").replace(/^http:\/\//, "");

  /* Own working and review hosts serve normal routes directly, including encoded nested paths.
     Legacy frame URLs retain their encoded `path` query contract. See lib/preview-route.ts. */
  const srcFor = (show: boolean, at: string) =>
    show && preview
      ? workingCopy
        ? `${preview.src.replace(/\/+$/, "")}${at.startsWith("/") ? at : `/${at}`}`
        : previewIsOwnOrigin
          ? `${preview.src.replace(/\/+$/, "")}${at.startsWith("/") ? at : `/${at}`}`
          : `${preview.src}${preview.src.includes("?") ? "&" : "?"}path=${encodeRouteQuery(at)}`
      : `${origin}${at}${at.includes("?") ? "&" : "?"}v=${encodeURIComponent(version)}`;

  /* The URL is held against the document's identity, and React sets the iframe's src from it. A
     token refresh or a step of progress changes the URL we would mint, never the identity, so it
     never reaches the iframe. Only a new identity replaces the held URL, and that is one load. */
  const identity = frameIdentity(
    showing,
    preview?.revision ?? null,
    origin,
    version,
  );
  const [held, setHeld] = useState(() => ({
    identity,
    src: srcFor(showing, "/"),
  }));
  /* A finished publish asks the frame to reload once after its status settles. */
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    const reload = () => setReloadKey((count) => count + 1);
    window.addEventListener("wh:frame-reload", reload);
    return () => window.removeEventListener("wh:frame-reload", reload);
  }, []);

  /* A working-copy or review host is its own origin, so its own path announcements arrive with
     that origin; the live site's origin still speaks for a legacy relative frame. */
  const submittedOrigin = (() => {
    try {
      const parsed = new URL(held.src);
      return /(^|\.)weareheadless\.site$/i.test(parsed.hostname)
        ? parsed.origin
        : "";
    } catch {
      return "";
    }
  })();
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        (event.origin === origin ||
          (submittedOrigin !== "" && event.origin === submittedOrigin)) &&
        event.data?.wh === "path" &&
        typeof event.data.path === "string"
      )
        setPath(event.data.path);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, submittedOrigin]);

  useEffect(() => {
    const moved = holdFrame(held, { identity, src: srcFor(showing, path) });
    // Same document: a refreshed credential, a new step, or a route change is not a navigation.
    if (moved === held) return;
    setHeld(moved);
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2400);
    return () => clearTimeout(timer);
    // A different prepared change, or a different live site, is what moves the frame on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  /* Only a frame with neither a change preview nor a loading placeholder is the live public site:
     an unpublished draft or a private preview URL is always `showing`, and while the workspace is
     still starting `placeholder` takes the frame's place. */
  const liveSite = !showing && !placeholder;
  const previewing = showing || Boolean(placeholder);

  /* While editing, the sweep says the site is being worked on; the static "change not live" label
     does not take it away. An error is its own message in the chat, never the sweep. */
  const label = placeholder
    ? "Starting"
    : working
      ? "Updating"
      : showing
        ? workingCopy
          ? "Working copy · not live"
          : "Preview · change not live"
        : "Live site";
  const state = placeholder
    ? "starting"
    : working
      ? "working"
      : showing
        ? "preview"
        : flash
          ? "fresh"
          : "live";
  /* The working copy and a review host are our own sites zone: a normal cross-origin frame
     keeps its scripts, storage and menu usable, while a legacy relative frame stays sandboxed. */
  let ownPreviewOrigin = false;
  try {
    ownPreviewOrigin = /(^|\.)weareheadless\.site$/i.test(
      new URL(held.src).hostname,
    );
  } catch {
    ownPreviewOrigin = false;
  }

  return (
    <div
      className="viewer"
      data-expanded={expanded || undefined}
      data-phone={phone ? "true" : undefined}
      data-preview={previewing ? "true" : undefined}
      data-working-copy={workingCopy ? "true" : undefined}
      data-revision={preview?.preparedRevision ?? undefined}
    >
      <div className="toolbar">
        <span
          className="status"
          data-state={state}
          title={
            preview?.preparedRevision
              ? `Revision ${preview.preparedRevision} of your site's own source`
              : workingCopy
                ? "Your site's own dev server on its working copy"
                : undefined
          }
        >
          <span className="status-dot" aria-hidden="true" />
          {label}
        </span>
        <a
          className="address"
          data-preview={previewing ? "true" : undefined}
          href={showing ? srcFor(true, path) : url}
          target="_blank"
          rel="noreferrer"
          title={
            showing
              ? workingCopy
                ? "Your site's working copy. Your live site is unchanged until you publish."
                : "A preview of the change. Your live site is unchanged."
              : liveSite
                ? "Your live site. Open it in a new tab."
                : "A preview of your site. Open the live site in a new tab."
          }
        >
          <b className="address-flag">
            {liveSite ? "Live site" : workingCopy ? "Working copy" : "Preview"}
          </b>
          <span>
            {host}
            {path}
          </span>
          <Icon name="external" size={14} />
        </a>
        <div className="seg" role="group" aria-label="View as">
          <button
            type="button"
            aria-pressed={!phone}
            aria-label="Desktop preview"
            onClick={() => setPhone(false)}
            title="Desktop preview"
          >
            <Icon name="desktop" size={16} />
          </button>
          <button
            type="button"
            aria-pressed={phone}
            aria-label="Phone preview"
            onClick={() => setPhone(true)}
            title="Phone preview"
          >
            <Icon name="phone" size={16} />
          </button>
        </div>
        <button
          type="button"
          className="workspaceToolbarButton expandPreview"
          aria-pressed={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Exit full screen" : "Full screen"}
        </button>
        {actions}
      </div>
      <div className="bezel bezel-fill" data-flash={flash ? "true" : undefined}>
        <div className="bezel-core viewer-stage">
          {/* The working copy and a held review are on our own sites zone, cross-origin to the
              app like any site: no sandbox, so their own scripts, storage and menus work. A legacy
              relative frame is our own document and stays sandboxed in an opaque origin. */}
          {placeholder ?? (
            <iframe
              key={`${held.identity}:${reloadKey}`}
              onLoad={() => setLoaded(held.identity)}
              src={held.src}
              title={
                showing
                  ? workingCopy
                    ? "Your site's working copy"
                    : "Preview of the proposed change"
                  : liveSite
                    ? "Your live site"
                    : "Preview of your site"
              }
              sandbox={
                showing && !ownPreviewOrigin ? "allow-scripts" : undefined
              }
            />
          )}
          {(placeholder || loaded !== held.identity) && loadingAllowed ? (
            <div
              className="previewProgress"
              role="progressbar"
              aria-label={
                liveSite
                  ? "Loading live site"
                  : workingCopy
                    ? "Loading working copy"
                    : "Loading preview"
              }
            />
          ) : null}
          {working && !placeholder ? (
            <div className="scan" aria-hidden="true" />
          ) : null}
          {progress}
        </div>
      </div>
    </div>
  );
}
