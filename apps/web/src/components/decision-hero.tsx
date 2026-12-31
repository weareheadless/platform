import Link from "next/link";
import type { ReactNode } from "react";

import type { FeedEntry } from "@/lib/feed";
import { feedHref } from "@/lib/feed-links";

/**
 * The one decision the page is asking for.
 *
 * Eyebrow, title, one reason, the proof as a hairline metric row, and a plus that opens the
 * change in place. It is a `<details>`, so a click never navigates away from the desk; the one
 * action the surface owns sits on the panel floor beside it (see `DecisionAction`).
 */
export function DecisionHero({ entry, base }: { entry: FeedEntry; base: string }) {
  return (
    <details className="decision-hero" data-kind={entry.preview.kind} data-source={entry.source}>
      <summary>
        <span className="decision-hero-main">
          {entry.eyebrow ? <span className="decision-eyebrow">{entry.eyebrow}</span> : null}
          <span className="decision-title">{entry.title}</span>
          {entry.why ? <span className="decision-why">{entry.why}</span> : null}
          {entry.proof?.length ? (
            <span className="decision-proof" aria-label="The evidence">
              {entry.proof.slice(0, 3).map((proof) => (
                <span key={`${proof.label}:${proof.value}`} className="proof-chip" title={proof.source}>
                  <b>{proof.value}</b><span>{proof.label}</span>
                </span>
              ))}
            </span>
          ) : null}
          <span className="decision-disclosure" aria-hidden="true">+</span>
        </span>
      </summary>
      <EntryExpansion entry={entry} base={base} showActions={false} />
    </details>
  );
}

/** The surface's single accent action: the decision itself, always visible on the hero's floor. */
export function DecisionAction({ entry, base, siteId }: { entry: FeedEntry; base: string; siteId?: string | null }) {
  const target = decisionTarget(entry, base);
  const primary = entry.actions.find((action) => action.variant === "primary") ?? entry.actions[0];
  return (
    <ActionLink href={target.external ? target.href : feedHref(base, target.href, siteId)} external={target.external} primary>
      {primary?.label ?? ctaFor(entry)}<span className="btn-arrow" aria-hidden="true">→</span>
    </ActionLink>
  );
}

/**
 * What opening a row shows: the change, the draft, the message, the numbers, the evidence, then
 * what happens next and the ways to act. One body for the hero, the queue and the history, so the
 * three cannot drift apart.
 */
export function EntryExpansion({
  entry,
  base,
  showActions = true,
  siteId,
  actionsSlot,
}: {
  entry: FeedEntry;
  base: string;
  showActions?: boolean;
  siteId?: string | null;
  actionsSlot?: ReactNode;
}) {
  const target = decisionTarget(entry, base);
  const preview = entry.preview;
  const actions = entry.actions.length ? entry.actions : [{ label: ctaFor(entry), href: target.href, external: target.external, variant: "primary" as const }];
  return (
    <div className="entry-expansion">
      {preview.kind === "page-change" ? (
        <div className="entry-change">
          <span className="entry-label">The change</span>
          {preview.before ? <p><del>{preview.before}</del></p> : null}
          <p>{preview.after}</p>
        </div>
      ) : null}
      {(preview.kind === "article" || preview.kind === "newsletter" || preview.kind === "social") ? (
        <>
          <span className="entry-label">{preview.kind === "social" ? "The post" : "The draft"}</span>
          {preview.mediaUrl ? (
            <div className="post-media">
              {preview.mediaKind === "video" ? <video src={`${preview.mediaUrl}#t=0.5`} controls preload="metadata" playsInline /> : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview.mediaUrl} alt="" loading="lazy" />
              )}
            </div>
          ) : null}
          {preview.lines ? <p className="feed-lines">{preview.lines}</p> : null}
        </>
      ) : null}
      {preview.kind === "message" ? <p className="feed-lines"><strong>{preview.from}</strong> {preview.lines}</p> : null}
      {preview.kind === "publish" && preview.collection ? <p className="feed-lines">Collection: {preview.collection}</p> : null}
      {preview.kind === "numbers" ? (
        <p className="feed-lines">
          {preview.query ? `Query: ${preview.query} · ` : ""}
          {preview.position == null ? "Position unavailable" : `Position #${Math.round(preview.position)}`} ·
          {" "}{preview.impressions == null ? "Impressions not recorded" : `${preview.impressions.toLocaleString("en-GB")} impressions`} ·
          {" "}{preview.clicks == null ? "Clicks not recorded" : `${preview.clicks.toLocaleString("en-GB")} clicks`}
        </p>
      ) : null}
      {preview.kind === "research" ? (
        <>
          {preview.lines ? <p className="feed-lines">{preview.lines}</p> : null}
          {preview.query ? <p className="feed-lines">People search: “{preview.query}”</p> : null}
          {preview.sources?.length ? <details className="widget-details"><summary>What it was read from</summary>
            <ul className="widget-sources">{preview.sources.slice(0, 3).map((source) => <li key={source.url}>
              <a href={source.url} target="_blank" rel="noreferrer">{source.title ?? humanProvider(source.provider) ?? source.url}</a>
            </li>)}</ul>
          </details> : null}
        </>
      ) : null}
      {entry.what ? <p className="entry-what"><span className="entry-label">What happens next</span>{entry.what}</p> : null}
      {actionsSlot}
      {showActions ? (
        <div className="decision-actions">
          {actions.map((action, index) => (
            <ActionLink key={`${action.label}:${action.href}`} href={action.external ? action.href : feedHref(base, action.href, siteId)} external={Boolean(action.external)} primary={action.variant === "primary" && index === 0}>
              {action.label}<span className="btn-arrow" aria-hidden="true">→</span>
            </ActionLink>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ActionLink({ href, external, primary, children }: { href: string; external: boolean; primary: boolean; children: ReactNode }) {
  const className = primary ? "act" : "quiet-link";
  return external ? <a className={className} href={href} target="_blank" rel="noreferrer">{children}</a> : <Link className={className} href={href}>{children}</Link>;
}

/** A provider id is not a name: show the words, lower case, exactly as the source calls itself. */
function humanProvider(provider?: string | null): string | null {
  return provider ? provider.replace(/_/g, " ") : null;
}

export function decisionTarget(entry: FeedEntry, base: string): { href: string; external: boolean } {
  const primary = entry.actions.find((action) => action.variant === "primary") ?? entry.actions[0];
  if (primary) return { href: primary.href, external: Boolean(primary.external) };
  switch (entry.preview.kind) {
    case "numbers": return { href: `${base}/analytics`, external: false };
    case "publish": return { href: `${base}/content?view=published`, external: false };
    default: return { href: `${base}/content?view=waiting`, external: false };
  }
}

const CTA: Record<FeedEntry["preview"]["kind"], string> = {
  newsletter: "Open in HubSpot", article: "Review article", social: "Review post", "page-change": "Review change",
  research: "Review finding", numbers: "See the numbers", publish: "See what went out", message: "Read the message",
};
function ctaFor(entry: FeedEntry): string {
  const primary = entry.actions.find((action) => action.variant === "primary");
  return primary ? (primary.label === "See the idea" ? "Review change" : primary.label) : CTA[entry.preview.kind];
}
