"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The owner's real site, live, next to the chat. When a change goes live (version changes),
 * the frame reloads the page the owner was looking at; the site tells us its path.
 */
export function SiteFrame({ url, version, working }: { url: string; version: string; working: boolean }) {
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
    const timer = setTimeout(() => setFlash(false), 2500);
    return () => clearTimeout(timer);
  }, [version, origin]);

  return (
    <div className="site-frame" data-phone={phone ? "true" : undefined}>
      <div className="site-frame__bar">
        <span className="site-frame__dot" aria-hidden="true" />
        <span className="site-frame__label">{working ? "Your site, updating as I work…" : flash ? "Just updated" : "Your site, live"}</span>
        <div className="seg" role="group" aria-label="View as">
          <button type="button" aria-pressed={!phone} onClick={() => setPhone(false)}>Computer</button>
          <button type="button" aria-pressed={phone} onClick={() => setPhone(true)}>Phone</button>
        </div>
        <a className="site-frame__open" href={url} target="_blank" rel="noreferrer">Open ↗</a>
      </div>
      <div className="site-frame__stage" data-flash={flash ? "true" : undefined}>
        <iframe ref={frame} src={`${url}/?v=${encodeURIComponent(version)}`} title="Your website" />
      </div>
    </div>
  );
}
