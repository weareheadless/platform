import Link from "next/link";
import type { ReactNode } from "react";
import { MARKETING_VIEWS, VIEW_LABEL, marketingViewHref, type MarketingView } from "@/lib/marketing-projection";
import { day, type EvidenceLine, type Questions } from "@/lib/marketing-projection";
import type { readQuestionResponses } from "@/lib/specialist-turns";

/** What every Marketing view needs to build links and offer the owner's actions. */
export type MarketingContext = {
  customerId: string;
  siteId: string;
  siteName: string | null;
  /** `/c/<customer>` */
  base: string;
  /** `?marketingSite=<site>`, so other sections return to this site. */
  returnScope: string;
  questions: Questions;
  responses?: Awaited<ReturnType<typeof readQuestionResponses>> | null;
  /** The designated marketing owner may answer questions and leave notes. */
  owner: boolean;
  /** The note form for one idea, offered to the designated marketing owner only. */
  note?: (title: string) => ReactNode;
};

export const viewHref = (ctx: MarketingContext, view: MarketingView, detail?: { role?: string; item?: string }) =>
  marketingViewHref(ctx.customerId, ctx.siteId, view, detail);

export function MkTabs({ ctx, active }: { ctx: MarketingContext; active: MarketingView }) {
  return (
    <nav className="mk-tabs" aria-label="Marketing views">
      {MARKETING_VIEWS.map((view) => (
        <Link key={view} className="mk-tab" href={viewHref(ctx, view)} aria-current={view === active ? "page" : undefined}>
          {VIEW_LABEL[view]}
        </Link>
      ))}
    </nav>
  );
}

export function MkKicker({ children, tone }: { children: ReactNode; tone?: "warm" | "fail" }) {
  return <p className={`mk-kicker${tone ? ` mk-${tone}` : ""}`}>{children}</p>;
}

export function MkHead({ kicker, title, lead, small }: { kicker?: ReactNode; title: ReactNode; lead?: ReactNode; small?: boolean }) {
  return (
    <header className={`mk-head${small ? " mk-head-small" : ""}`}>
      {kicker ? <MkKicker>{kicker}</MkKicker> : null}
      <h2 className="mk-h1">{title}</h2>
      {lead ? <p className="mk-lead">{lead}</p> : null}
    </header>
  );
}

export function MkCard({ children, tone, label, id }: {
  children: ReactNode; tone?: "decision" | "fail" | "quiet" | "info"; label?: string; id?: string;
}) {
  return (
    <section id={id} className={`mk-card${tone ? ` mk-card-${tone}` : ""}`} aria-label={label}>
      {children}
    </section>
  );
}

export function MkLink({ href, children, external }: { href: string; children: ReactNode; external?: boolean }) {
  return external ? (
    <a className="mk-link" href={href} target="_blank" rel="noreferrer">{children} <span aria-hidden="true">↗</span></a>
  ) : (
    <Link className="mk-link" href={href}>{children} <span aria-hidden="true">→</span></Link>
  );
}

export function MkCta({ href, children, quiet }: { href: string; children: ReactNode; quiet?: boolean }) {
  return <Link className={`mk-cta${quiet ? " mk-cta-quiet" : ""}`} href={href}>{children}</Link>;
}

export function MkBack({ href, children }: { href: string; children: ReactNode }) {
  return <Link className="mk-back" href={href}><span aria-hidden="true">←</span> {children}</Link>;
}

export function MkPill({ children, tone }: { children: ReactNode; tone?: "ok" | "wait" | "fail" }) {
  return <span className={`mk-pill${tone ? ` mk-pill-${tone}` : ""}`}>{children}</span>;
}

export function MkBlock({ title, children }: { title: string; children: ReactNode }) {
  return <div className="mk-block"><h3>{title}</h3><p>{children}</p></div>;
}

export function MkDisclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return <details className="mk-details"><summary>{summary}</summary>{children}</details>;
}

/** Four linked status cells. A missing value is "Unknown", never a zero. */
export function MkStatusPath({ items, label }: {
  label: string; items: { label: string; value: string | null; note: string; href: string }[];
}) {
  return (
    <nav className="mk-path" aria-label={label}>
      {items.map((item) => (
        <Link key={item.label} className="mk-path-item" href={item.href}>
          <small>{item.label}</small>
          <b>{item.value ?? <span className="mk-unknown">Unknown</span>}</b>
          <span>{item.note}</span>
        </Link>
      ))}
    </nav>
  );
}

export function MkLinks({ children }: { children: ReactNode }) {
  return <p className="mk-links">{children}</p>;
}

export function MkEvidence({ kinds, count }: { kinds: string[]; count: number }) {
  return (
    <p className="mk-evidence">
      <span>Evidence</span> {kinds.join(" · ")} <span className="mk-muted">({count} {count === 1 ? "reference" : "references"})</span>
    </p>
  );
}

/** Each source with its readable label and its own date; a source without a record says so. */
export function MkSources({ lines }: { lines: EvidenceLine[] }) {
  if (!lines.length) return null;
  return (
    <ul className="mk-sources" aria-label="Sources">
      {lines.map((line) => (
        <li key={line.key}>
          <span className="mk-muted">{line.kind}</span>{" · "}
          {line.label ? (
            line.url ? <a href={line.url} target="_blank" rel="noreferrer noopener">{line.label} <span aria-hidden="true">↗</span></a> : line.label
          ) : <span className="mk-unknown">Original record not attached to this review</span>}
          {line.label ? (
            <span className="mk-muted">{" · "}{line.date ? <>Source date <time dateTime={line.date}>{day(line.date)}</time></> : "Source date not recorded"}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function MkMissing({ back, children }: { back: { href: string; label: string }; children: ReactNode }) {
  return (
    <MkCard tone="quiet" label="Not available">
      <h2 className="mk-h3">This record isn’t part of the current review.</h2>
      <p className="mk-muted">{children}</p>
      <MkLink href={back.href}>{back.label}</MkLink>
    </MkCard>
  );
}
