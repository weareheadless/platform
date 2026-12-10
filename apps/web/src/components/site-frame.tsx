"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";

/**
 * The owner's site at the centre of the screen — always as a preview, never as the live thing.
 *
 * This is the design window: it exists to show the site while it is being changed, so it does not
 * pretend to be the live address. The bar says "Preview" over the site's own host, and opening the
 * live site is its own link. When a change is waiting (a sketch, or words held for approval), the
 * same window shows the change instead of the page.
 */
export type PreviewFrame = { src: string; label: string };

export function SiteFrame({
  url,
  version,
  working,
  actions,
  preview = null,
}: {
  url: string;
  version: string;
  working: boolean;
  actions?: React.ReactNode;
  preview?: PreviewFrame | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [path, setPath] = useState("/");
  const [phone, setPhone] = useState(false);
  const [flash, setFlash] = useState(false);
  const first = useRef(true);
  const origin = new URL(url).origin;
  const showing = preview !== null;
  const host = url.replace(/^https:\/\//, "").replace(/^http:\/\//, "");

  /* The change keeps the page the owner was last looking at, so opening it does not throw them
     back to the home page. */
  const srcFor = (show: boolean, at: string) =>
    show && preview
      ? `${preview.src}${preview.src.includes("?") ? "&" : "?"}path=${encodeURIComponent(at)}`
      : `${origin}${at}${at.includes("?") ? "&" : "?"}v=${encodeURIComponent(version)}`;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin === origin && event.data?.wh === "path" && typeof event.data.path === "string") setPath(event.data.path);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (frame.current) frame.current.src = srcFor(showing, path);
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2400);
    return () => clearTimeout(timer);
    // A finished turn, or a new proposed change, is what moves the frame on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, origin, preview?.src]);

  return (
    <div className="viewer" data-phone={phone ? "true" : undefined} data-preview="true">
      <div className="toolbar">
        <span className="status" data-state={showing ? "preview" : flash ? "fresh" : working ? "working" : "preview"}>
          <span className="status-dot" aria-hidden="true" />
          {showing ? "Preview · change not live" : working ? "Updating" : flash ? "Updated · preview" : "Preview"}
        </span>
        <a
          className="address"
          data-preview="true"
          href={url}
          target="_blank"
          rel="noreferrer"
          title={showing ? "A preview of the change. Your live site is unchanged." : "A preview of your site. Open the live site in a new tab."}
        >
          <b className="address-flag">Preview</b>
          <span>
            {host}
            {path}
          </span>
          <Icon name="external" size={14} />
        </a>
        <div className="seg" role="group" aria-label="View as">
          <button type="button" aria-pressed={!phone} aria-label="Desktop preview" onClick={() => setPhone(false)} title="Desktop preview">
            <Icon name="desktop" size={16} />
          </button>
          <button type="button" aria-pressed={phone} aria-label="Phone preview" onClick={() => setPhone(true)} title="Phone preview">
            <Icon name="phone" size={16} />
          </button>
        </div>
        {actions}
      </div>
      <div className="bezel bezel-fill" data-flash={flash ? "true" : undefined}>
        <div className="bezel-core viewer-stage">
          {/* A change is drawn by our own document, so the frame sandboxes it: the page's scripts
              run (the hero is a custom element) in an opaque origin that cannot reach the app. The
              live site is its own origin and needs none of that. */}
          <iframe
            ref={frame}
            src={srcFor(showing, "/")}
            title={showing ? "Preview of the proposed change" : "Preview of your site"}
            sandbox={showing ? "allow-scripts" : undefined}
          />
          {working && !showing ? <div className="scan" aria-hidden="true" /> : null}
        </div>
      </div>
    </div>
  );
}
