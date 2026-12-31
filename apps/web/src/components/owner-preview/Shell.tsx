"use client";

/**
 * Owner workspace shell for the interactive design review (platform #50).
 *
 * Preview only: not mounted by any production route. It renders the six owner destinations, the
 * business and site the preview is about, and the page passed in `children`. Navigation never
 * touches the network; every link calls `go(route)` and the orchestrator decides what to render.
 * All business wording arrives in props, so nothing here names a customer.
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";

export type ShellProps = {
  /** Current route, e.g. "today", "marketing/drafts", "settings/connections". */
  page: string;
  go: (page: string) => void;
  /** Display name of the business the workspace belongs to. */
  business: string;
  /** The site currently in scope (its public host or name). */
  site: string;
  children: ReactNode;
};

type Destination = { route: string; label: string; icon: string };

/** The six owner destinations, in rail order. */
export const DESTINATIONS: readonly Destination[] = [
  { route: "today", label: "Today", icon: "M4 5h16v14H4zM4 9h16M9 13h6" },
  { route: "leads", label: "Leads", icon: "M3 6h18v12H3zM3 7l9 6 9-6" },
  { route: "website", label: "Website", icon: "M3 4h18v16H3zM3 8.5h18M6.5 6.2h.01M9 6.2h.01" },
  { route: "marketing", label: "Marketing", icon: "M12 3l2.4 5.6L20 11l-5.6 2.4L12 19l-2.4-5.6L4 11l5.6-2.4z" },
  { route: "analytics", label: "Analytics", icon: "M4 20V11M10 20V5M16 20v-7M21 20H3" },
  { route: "settings", label: "Settings", icon: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" },
];

/** The destination a route belongs to: "marketing/drafts" is in Marketing. Unknown routes match none. */
export function destinationOf(page: string): string {
  return page.split("/")[0] ?? "";
}

/** Human label for the view inside a destination ("marketing/run" → "Run"). Null at the top level. */
function viewLabel(page: string): string | null {
  const view = page.split("/").slice(1).join(" / ");
  if (!view) return null;
  return view.replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function Glyph({ d }: { d: string }) {
  return (
    <svg className="ow-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

/** A link that routes through `go` but keeps a real href, so it stays keyboard and middle-click sane. */
export function RouteLink({
  to,
  go,
  className,
  children,
  current,
  label,
}: {
  to: string;
  go: (page: string) => void;
  className?: string;
  children: ReactNode;
  current?: boolean;
  label?: string;
}) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    go(to);
  };
  return (
    <a
      href={`#${to}`}
      className={className}
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      aria-label={label}
    >
      {children}
    </a>
  );
}

export function Shell({ page, go, business, site, children }: ShellProps) {
  const active = destinationOf(page);
  const activeLabel = DESTINATIONS.find((d) => d.route === active)?.label ?? null;
  const view = viewLabel(page);
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  // After a route change, move focus to the new content so keyboard and screen-reader users land
  // on it instead of on a link that no longer exists. The first render keeps the browser default.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus({ preventScroll: true });
  }, [page]);

  return (
    <div className="ow">
      <a className="ow-skip" href="#ow-content">
        Skip to content
      </a>
      <header className="ow-top">
        <div className="ow-top-in">
          <RouteLink to="today" go={go} className="ow-mark" label="wah. Today">
            wah<span>.</span>
          </RouteLink>
          <div className="ow-scope">
            <b className="ow-business">{business}</b>
            <span className="ow-site" title="Site in view">
              <span className="ow-site-dot" aria-hidden="true" />
              {site}
            </span>
          </div>
          <div className="ow-top-end">
            <span className="ow-badge" title="Nothing in this preview changes records, approves or sends">
              Design preview · No live actions
            </span>
            <RouteLink to="settings/connections" go={go} className="ow-top-link">
              Connections <span aria-hidden="true">↗</span>
            </RouteLink>
          </div>
        </div>
      </header>

      <div className="ow-frame">
        <nav className="ow-nav" aria-label="Workspace">
          <ul>
            {DESTINATIONS.map((d) => (
              <li key={d.route}>
                <RouteLink to={d.route} go={go} className="ow-nav-item" current={d.route === active}>
                  <Glyph d={d.icon} />
                  <span>{d.label}</span>
                </RouteLink>
              </li>
            ))}
          </ul>
        </nav>

        <main className="ow-main" id="ow-content" tabIndex={-1} ref={main}>
          {view && activeLabel ? (
            <p className="ow-crumb">
              <RouteLink to={active} go={go}>
                <span aria-hidden="true">←</span> {activeLabel}
              </RouteLink>
              <span aria-hidden="true">/</span>
              <span aria-current="location">{view}</span>
            </p>
          ) : null}
          {children}
          <footer className="ow-foot">
            Design preview · Illustrative records supplied by the review · Nothing here approves, sends or
            publishes.
          </footer>
        </main>
      </div>
    </div>
  );
}
