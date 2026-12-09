"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";

/**
 * The owner's site, at the centre of the screen — and when there is a proposed change, the
 * change itself.
 *
 * A proposal is a sketch drawn on the page the site serves today, so the frame opens on it and
 * the address bar says "Preview" with the site's own host: the owner is never shown a proposed
 * page that looks like the live one. The Live/Preview switch is there to go back; when the turn
 * ends and the change has been released, the frame reloads the real page.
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
  const [mode, setMode] = useState<"live" | "preview">(preview ? "preview" : "live");
  const first = useRef(true);
  const origin = new URL(url).origin;
  const showing = mode === "preview" && preview !== null;

  /* The sketch keeps the page the owner was last looking at, so switching to it does not throw
     them back to the home page. */
  const srcFor = (show: boolean, at: string) =>
    show && preview
      ? `${preview.src}?path=${encodeURIComponent(at)}`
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
    // A finished turn is the only thing that moves the frame on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, origin]);

  /* A new proposal arrives with the turn's refresh; opening it is the point of the sketch. */
  useEffect(() => {
    if (!preview) return;
    setMode("preview");
    if (frame.current) frame.current.src = `${preview.src}?path=${encodeURIComponent(path)}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.src]);

  const turn = (next: "live" | "preview") => {
    setMode(next);
    if (frame.current) frame.current.src = srcFor(next === "preview" && preview !== null, path);
  };

  return (
    <div className="viewer" data-phone={phone ? "true" : undefined} data-preview={showing ? "true" : undefined}>
      <div className="toolbar">
        <span className="status" data-state={showing ? "preview" : working ? "working" : flash ? "fresh" : "live"}>
          <span className="status-dot" aria-hidden="true" />
          {showing ? "Preview · not live" : working ? "Updating" : flash ? "Just updated" : "Online"}
        </span>
        {showing && preview ? (
          <span className="address" data-preview="true" title="A sketch of the change. Your live site is unchanged.">
            <b className="address-flag">Preview</b>
            <span>
              {preview.label}
              {path}
            </span>
          </span>
        ) : (
          <a className="address" href={url} target="_blank" rel="noreferrer" aria-label={`Open ${url} in a new tab`}>
            <span>{url.replace(/^https:\/\//, "")}</span>
            <Icon name="external" size={14} />
          </a>
        )}
        {preview ? (
          <div className="seg" data-wide="true" role="group" aria-label="Live site or proposed change">
            <button type="button" aria-pressed={!showing} onClick={() => turn("live")}>
              Live
            </button>
            <button type="button" aria-pressed={showing} onClick={() => turn("preview")}>
              Preview
            </button>
          </div>
        ) : null}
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
          <iframe ref={frame} src={srcFor(showing, "/")} title={showing ? "The proposed change" : "Your website"} />
          {working && !showing ? <div className="scan" aria-hidden="true" /> : null}
        </div>
      </div>
    </div>
  );
}
