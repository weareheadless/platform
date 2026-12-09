"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";

/**
 * The owner's real site, live, at the centre of the screen. When a change goes live (version
 * changes), the frame reloads the page the owner was looking at; the site tells us its path.
 */
export function SiteFrame({ url, version, working, actions }: { url: string; version: string; working: boolean; actions?: React.ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const path = useRef("/");
  const [phone, setPhone] = useState(false);
  const [flash, setFlash] = useState(false);
  const first = useRef(true);
  const origin = new URL(url).origin;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin === origin && event.data?.wh === "path" && typeof event.data.path === "string") path.current = event.data.path;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (frame.current) frame.current.src = `${origin}${path.current}${path.current.includes("?") ? "&" : "?"}v=${encodeURIComponent(version)}`;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2400);
    return () => clearTimeout(timer);
  }, [version, origin]);

  return (
    <div className="viewer" data-phone={phone ? "true" : undefined}>
      <div className="toolbar">
        <span className="status" data-state={working ? "working" : flash ? "fresh" : "live"}>
          <span className="status-dot" aria-hidden="true" />
          {working ? "Updating" : flash ? "Just updated" : "Online"}
        </span>
        <a className="address" href={url} target="_blank" rel="noreferrer" aria-label={`Open ${url} in a new tab`}>
          <span>{url.replace(/^https:\/\//, "")}</span>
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
          <iframe ref={frame} src={`${url}/?v=${encodeURIComponent(version)}`} title="Your website" />
          {working ? <div className="scan" aria-hidden="true" /> : null}
        </div>
      </div>
    </div>
  );
}
