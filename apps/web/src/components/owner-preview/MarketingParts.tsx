"use client";

/**
 * Reusable pieces of the Marketing preview. Generic: no business wording, only structure and the
 * workspace's own labels. Navigation always goes through `go` via the shell's RouteLink.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { RouteLink } from "./Shell";
import type { MkAction, MkStatus, MkTrailStep } from "./Marketing";

type Go = (page: string) => void;

export const MK_TABS = [
  { view: "", label: "Briefing" },
  { view: "strategy", label: "Strategy" },
  { view: "investigations", label: "Investigations" },
  { view: "opportunities", label: "Opportunities" },
  { view: "delivery", label: "Delivery" },
  { view: "results", label: "Results" },
] as const;

/** Detail routes belong to the view they were opened from. */
const PARENT: Record<string, string> = {
  drafts: "",
  notes: "",
  research: "investigations",
  search: "opportunities",
  run: "delivery",
};

export function tabOf(view: string): string {
  if (MK_TABS.some((t) => t.view === view)) return view;
  return PARENT[view] ?? "";
}

export function routeOf(view: string): string {
  return view ? `marketing/${view}` : "marketing";
}

export function MkTabs({ active, go }: { active: string; go: Go }) {
  const ref = useRef<HTMLElement>(null);
  // On narrow screens the tab row scrolls; keep the active view visible without moving the page.
  useEffect(() => {
    const nav = ref.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab) return;
    const left = tab.offsetLeft - nav.offsetLeft;
    if (left < nav.scrollLeft || left + tab.offsetWidth > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = left - 12;
    }
  }, [active]);
  return (
    <nav className="mk-tabs" aria-label="Marketing views" ref={ref}>
      {MK_TABS.map((t) => (
        <RouteLink key={t.label} to={routeOf(t.view)} go={go} className="mk-tab" current={t.view === active}>
          {t.label}
        </RouteLink>
      ))}
    </nav>
  );
}

/** A secondary text link with the workspace's arrow. */
export function MkLink({ to, go, children, className }: { to: string; go: Go; children: ReactNode; className?: string }) {
  return (
    <RouteLink to={to} go={go} className={className ? `mk-link ${className}` : "mk-link"}>
      {children} <span aria-hidden="true">↗</span>
    </RouteLink>
  );
}

export function MkActionLink({ a, go }: { a: MkAction; go: Go }) {
  return (
    <MkLink to={a.to} go={go}>
      {a.label}
    </MkLink>
  );
}

/** The one prominent verb + object on a card. */
export function MkCta({ a, go, quiet }: { a: MkAction; go: Go; quiet?: boolean }) {
  return (
    <RouteLink to={a.to} go={go} className={quiet ? "mk-cta mk-cta-quiet" : "mk-cta"}>
      {a.label} <span aria-hidden="true">→</span>
    </RouteLink>
  );
}

export function MkBack({ to, go, children }: { to: string; go: Go; children: ReactNode }) {
  return (
    <RouteLink to={to} go={go} className="mk-back">
      <span aria-hidden="true">←</span> {children}
    </RouteLink>
  );
}

export function MkKicker({ children, tone }: { children: ReactNode; tone?: "warm" | "fail" }) {
  return <p className={tone ? `mk-kicker mk-${tone}` : "mk-kicker"}>{children}</p>;
}

/** View heading: kicker, editorial title and an optional lead. */
export function MkHead({ kicker, title, lead, small }: { kicker: ReactNode; title: ReactNode; lead?: ReactNode; small?: boolean }) {
  return (
    <header className={small ? "mk-head mk-head-small" : "mk-head"}>
      <MkKicker>{kicker}</MkKicker>
      <h1 className="mk-h1">{title}</h1>
      {lead ? <p className="mk-lead">{lead}</p> : null}
    </header>
  );
}

export function MkCard({
  children,
  tone,
  className,
  label,
}: {
  children: ReactNode;
  tone?: "decision" | "fail" | "info" | "quiet";
  className?: string;
  label?: string;
}) {
  const cls = ["mk-card", tone ? `mk-card-${tone}` : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <section className={cls} aria-label={label}>
      {children}
    </section>
  );
}

export function MkGrid({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={wide ? "mk-grid mk-grid-wide" : "mk-grid"}>{children}</div>;
}

/** Labelled paragraph used in reports and proposal traces. */
export function MkBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mk-block">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

export function MkDisclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="mk-details">
      <summary>{summary}</summary>
      <p>{children}</p>
    </details>
  );
}

export function MkTags({ items }: { items: string[] }) {
  return (
    <ul className="mk-tags">
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

export function MkPill({ children, tone }: { children: ReactNode; tone?: "fail" | "wait" | "ok" | "plain" }) {
  return <span className={`mk-pill mk-pill-${tone ?? "plain"}`}>{children}</span>;
}

/** Compact status links. A null value reads "Unknown"; it is never shown as zero. */
export function MkStatusPath({ items, go, label }: { items: MkStatus[]; go: Go; label: string }) {
  return (
    <nav className="mk-path" aria-label={label}>
      {items.map((s) => (
        <RouteLink key={s.label} to={s.to} go={go} className="mk-path-item">
          <small>{s.label}</small>
          <b>
            {s.value ?? "Unknown"} <span aria-hidden="true">↗</span>
          </b>
          <span>{s.note}</span>
        </RouteLink>
      ))}
    </nav>
  );
}

/** Evidence → interpretation trail; each step opens its record. */
export function MkTrail({ steps, go }: { steps: MkTrailStep[]; go: Go }) {
  return (
    <ol className="mk-trail">
      {steps.map((s) => (
        <li key={s.label}>
          <MkKicker>{s.label}</MkKicker>
          <p>{s.text}</p>
          <MkLink to={s.to} go={go}>
            {s.link}
          </MkLink>
        </li>
      ))}
    </ol>
  );
}

export function MkTile({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <article className={wide ? "mk-tile mk-tile-wide" : "mk-tile"}>{children}</article>;
}

export function MkGlyph({ d }: { d: string }) {
  return (
    <span className="mk-glyph" aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        <path d={d} />
      </svg>
    </span>
  );
}

export function MkLinks({ items, go }: { items: MkAction[]; go: Go }) {
  if (!items.length) return null;
  return (
    <p className="mk-links">
      {items.map((a) => (
        <MkActionLink key={a.to + a.label} a={a} go={go} />
      ))}
    </p>
  );
}

/** Key/value facts for a record: what, state, when. A null value reads as not recorded. */
export function MkFacts({ rows }: { rows: [string, string | null][] }) {
  return (
    <dl className="mk-facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={v ? undefined : "mk-unknown"}>{v ?? "Not recorded"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function MkNotFound({ go, to }: { go: Go; to: string }) {
  return (
    <MkCard tone="quiet" label="Record not found">
      <MkKicker>Not available</MkKicker>
      <h2 className="mk-h2">This record isn’t part of the current state.</h2>
      <p className="mk-muted">It may belong to the experimental review, or the link is out of date.</p>
      <MkBack to={to} go={go}>
        Back
      </MkBack>
    </MkCard>
  );
}
