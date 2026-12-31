"use client";

/**
 * Website: the design canvas stays the centre of the space.
 *
 * The canvas draws the site from the page records (photography, headline, sections) inside a
 * browser frame with the real controls: page picker, address, desktop/phone, full screen. Release
 * status sits beside it and says whether a marketing assignment is linked — only when the release
 * record names one. The change box is the editor's entry point; in this preview it sends nothing.
 *
 * Routes: `website` (`?p=<pageId>&device=phone`), `website/page/<id>`, `website/guide`.
 */
import { useEffect, useRef, useState } from "react";

import {
  Back,
  Eyebrow,
  formatNumber,
  Go,
  Missing,
  Provenance,
  sitePage,
  withFrom,
  type SitePage,
  type SpaceProps,
  type SpacesData,
} from "./SpacesShared";

export function SpacesWebsite(props: SpaceProps) {
  const [, section, id] = props.path;
  if (section === "guide") return <PageDetail {...props} id={props.data.website.guidePageId} />;
  if (section === "page") return <PageDetail {...props} id={id ?? null} />;
  if (section) return <PageDetail {...props} id={null} />;
  return <WebsiteHome {...props} />;
}

function SiteCanvas({ data, current, device }: { data: SpacesData; current: SitePage; device: "desktop" | "phone" }) {
  const preview = current.preview;
  return (
    <div className="ws-site" data-device={device}>
      <div className="ws-site-head">
        <b className="ws-site-brand">{data.website.brand}</b>
        <nav aria-label="Site navigation (preview)">
          {data.website.nav.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </nav>
        <span className="ws-site-pill">{data.website.languages.join(" · ")}</span>
      </div>
      <div className="ws-site-hero">
        <div className="ws-site-copy">
          <p className="ws-site-eyebrow">{preview.eyebrow}</p>
          <h2>{preview.headline}</h2>
          <p>{preview.body}</p>
          <span className="ws-site-cta">{preview.cta}</span>
        </div>
        {preview.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- fixture photography, not a Next asset
          <img src={preview.image} alt={preview.imageAlt} />
        ) : (
          <div className="ws-site-noimage">No image recorded for this page</div>
        )}
      </div>
      {preview.sections.length ? (
        <div className="ws-site-sections">
          {preview.sections.map((block) => (
            <div key={block.title}>
              <h3>{block.title}</h3>
              <p>{block.body}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WebsiteHome({ data, go, query, page }: SpaceProps) {
  const pages = data.website.pages;
  // Page and device start from the address (`?p=`, `?device=phone`) so a deep link opens the right
  // view; switching them afterwards is local, so the canvas does not jump back to the top.
  const [selectedId, setSelectedId] = useState(query.get("p"));
  const [device, setDevice] = useState<"desktop" | "phone">(query.get("device") === "phone" ? "phone" : "desktop");
  const current = pages.find((item) => item.id === selectedId) ?? pages[0] ?? null;
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const [prepared, setPrepared] = useState<string | null>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  const release = data.website.releases[0] ?? null;

  useEffect(() => {
    if (!expanded) return;
    exitRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const route = (next: { p?: string; device?: "desktop" | "phone" }) => {
    if (next.p) setSelectedId(next.p);
    if (next.device) setDevice(next.device);
  };

  if (!current) {
    return (
      <section className="ws-space">
        <Eyebrow>Website</Eyebrow>
        <h1 className="ws-title">What visitors see.</h1>
        <Missing title="No pages are recorded for this site">
          <p>The canvas appears once the site’s pages can be read.</p>
        </Missing>
      </section>
    );
  }

  const toolbar = (
    <div className="ws-toolbar" role="toolbar" aria-label="Preview controls">
      <span className="ws-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <label className="ws-select">
        <span className="ws-sr">Page</span>
        <select value={current.id} onChange={(event) => route({ p: event.target.value })}>
          {pages.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
      <span className="ws-url" title={`${data.business.domain}${current.path}`}>
        <span aria-hidden="true">🔒</span> {data.business.domain}
        <b>{current.path === "/" ? "" : current.path}</b>
      </span>
      <span className="ws-segmented" role="group" aria-label="View as">
        <button type="button" aria-pressed={device === "desktop"} onClick={() => route({ device: "desktop" })}>
          Desktop
        </button>
        <button type="button" aria-pressed={device === "phone"} onClick={() => route({ device: "phone" })}>
          Phone
        </button>
      </span>
      {expanded ? (
        <button type="button" ref={exitRef} className="ws-tool" onClick={() => setExpanded(false)}>
          Exit full screen
        </button>
      ) : (
        <button type="button" className="ws-tool" onClick={() => setExpanded(true)}>
          Full screen
        </button>
      )}
    </div>
  );

  return (
    <section className="ws-space ws-website" aria-labelledby="ws-website-title">
      <Eyebrow>
        Website · Live since {data.website.liveAt} · {data.website.language}
      </Eyebrow>
      <h1 id="ws-website-title" className="ws-title">What visitors see.</h1>

      <div className="ws-canvas-grid">
        <div className={expanded ? "ws-canvas ws-canvas-full" : "ws-canvas"} role={expanded ? "dialog" : undefined} aria-modal={expanded ? true : undefined} aria-label={expanded ? "Full-screen preview" : undefined}>
          {toolbar}
          <div className="ws-stage" data-device={device}>
            <SiteCanvas data={data} current={current} device={device} />
          </div>
        </div>

        <aside className="ws-canvas-side" aria-label="Release and page">
          <div className="ws-card ws-tight">
            <p className="ws-eyebrow">
              <span className="ws-live" aria-hidden="true" /> Live
            </p>
            {release ? (
              <>
                <h3 className="ws-h3">{release.summary}</h3>
                <p className="ws-muted">
                  {release.at} · {release.by}
                </p>
                <p className="ws-muted">{release.linkedAssignment ? `Linked assignment: ${release.linkedAssignment}` : "No linked marketing assignment verified."}</p>
              </>
            ) : (
              <p className="ws-muted">No release is recorded.</p>
            )}
          </div>
          <div className="ws-card ws-tight">
            <p className="ws-eyebrow">This page</p>
            <h3 className="ws-h3">{current.title}</h3>
            <p className="ws-muted">
              {current.kind} · {current.sessions === null ? "Sessions unknown" : `${formatNumber(current.sessions)} sessions`} · {data.website.pagesWindow}
            </p>
            <Go to={withFrom(`website/page/${current.id}`, page)} go={go}>
              Page details →
            </Go>
          </div>
          <form
            className="ws-card ws-tight ws-editor"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim()) setPrepared(draft.trim());
            }}
          >
            <label htmlFor="ws-change">
              <span className="ws-eyebrow">Ask for a change</span>
            </label>
            <textarea id="ws-change" rows={3} value={draft} placeholder={`For example: on ${current.title}, …`} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" className="ws-cta" disabled={!draft.trim()}>
              Prepare a preview
            </button>
            {prepared ? (
              <p className="ws-note" role="status">
                Nothing was sent. {data.website.editorNote}
              </p>
            ) : (
              <p className="ws-muted ws-small">{data.website.editorNote}</p>
            )}
          </form>
        </aside>
      </div>

      <div className="ws-split">
        <div>
          <div className="ws-bar">
            <h2 className="ws-h2">Pages</h2>
            <span className="ws-muted ws-small">Sessions · {data.website.pagesWindow}</span>
          </div>
          <ol className="ws-list">
            {pages.map((item) => (
              <li key={item.id}>
                <Go to={withFrom(`website/page/${item.id}`, page)} go={go} className={item.id === current.id ? "ws-row ws-row-on" : "ws-row"}>
                  <span className="ws-row-main">
                    <b>{item.title}</b>
                    <small>
                      {item.path} · {item.kind}
                    </small>
                  </span>
                  <span className="ws-num">{item.sessions === null ? "—" : formatNumber(item.sessions)}</span>
                </Go>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h2 className="ws-h2">Release history</h2>
          {data.website.releases.length ? (
            <ol className="ws-timeline">
              {data.website.releases.map((item) => (
                <li key={item.id}>
                  <details>
                    <summary>
                      <b>{item.summary}</b> <small>{item.at}</small>
                    </summary>
                    <p className="ws-muted">Released by {item.by}.</p>
                    <p className="ws-muted">{item.linkedAssignment ? `Linked assignment: ${item.linkedAssignment}.` : "No linked marketing assignment verified."}</p>
                  </details>
                </li>
              ))}
            </ol>
          ) : (
            <p className="ws-empty">No releases recorded.</p>
          )}
        </div>
      </div>
      <Provenance data={data} />
    </section>
  );
}

function PageDetail({ data, go, query, id, page }: SpaceProps & { id: string | null }) {
  const current = sitePage(data, id);
  if (!current) {
    return (
      <section className="ws-space">
        <Back query={query} fallback="website" go={go} />
        <Missing title="This page is not in the site’s records">
          <p>It may have been renamed or removed. The page list shows what exists now.</p>
        </Missing>
      </section>
    );
  }
  return (
    <section className="ws-space" aria-labelledby="ws-page-title">
      <Back query={query} fallback="website" go={go} />
      <Eyebrow>
        Website / {current.kind} · {current.path}
      </Eyebrow>
      <h1 id="ws-page-title" className="ws-title">
        {current.title}
      </h1>
      <div className="ws-hero">
        <div>
          <p className="ws-eyebrow">{data.website.pagesWindow}</p>
          <p className="ws-big">{current.sessions === null ? "Sessions unknown" : `${formatNumber(current.sessions)} sessions`}</p>
          <p>{current.attribution}</p>
          <div className="ws-actions">
            <Go to={withFrom(`website?p=${encodeURIComponent(current.id)}`, page)} go={go} className="ws-cta">
              See it on the canvas →
            </Go>
            <Go to={withFrom("analytics/coverage", page)} go={go} className="ws-ghost">
              Check measurement dates
            </Go>
          </div>
        </div>
        {current.preview.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- fixture photography
          <img src={current.preview.image} alt={current.preview.imageAlt} />
        ) : null}
      </div>

      <h2 className="ws-h2">Recorded findings</h2>
      {current.findings.length ? (
        <ul className="ws-list">
          {current.findings.map((finding) => (
            <li key={finding.text} className="ws-finding">
              <p>{finding.text}</p>
              <small>
                {finding.source} · {finding.at} · {finding.approved ? "Change approved" : "No change has been approved"}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ws-empty">No findings are recorded for this page.</p>
      )}

      {current.links.length ? (
        <>
          <h2 className="ws-h2">Linked work</h2>
          <div className="ws-links">
            {current.links.map((link) => (
              <Go key={link.page + link.label} to={withFrom(link.page, page)} go={go} className="ws-row">
                <span className="ws-row-main">
                  <b>{link.label}</b>
                </span>
              </Go>
            ))}
          </div>
        </>
      ) : null}
      <Provenance data={data} />
    </section>
  );
}
