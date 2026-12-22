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
  const host = url.replace(/^https:\/\//, "").replace(/^http:\/\//, "");

  /* The change keeps the page the owner was last looking at, so opening it does not throw them
     back to the home page. The route the frame reported crosses as an encoded path, the same form
     the page and the frame route use, so a slash inside one segment stays `%2F` and is never
     double-encoded by a second pass. See lib/preview-route.ts. */
  const srcFor = (show: boolean, at: string) =>
    show && preview
      ? `${preview.src}${preview.src.includes("?") ? "&" : "?"}path=${encodeRouteQuery(at)}`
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

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin === origin &&
        event.data?.wh === "path" &&
        typeof event.data.path === "string"
      )
        setPath(event.data.path);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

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
          href={url}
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
      {progress ? <div className="viewerProgress">{progress}</div> : null}
      <div className="bezel bezel-fill" data-flash={flash ? "true" : undefined}>
        <div className="bezel-core viewer-stage">
          {/* A change is drawn by our own document, so the frame sandboxes it: the page's scripts
              run (the hero is a custom element) in an opaque origin that cannot reach the app. The
              live site is its own origin and needs none of that. */}
          {placeholder ?? (
            <iframe
              key={held.identity}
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
              sandbox={showing ? "allow-scripts" : undefined}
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
        </div>
      </div>
    </div>
  );
}
