import Link from "next/link";
import type { ReactNode } from "react";

import type { FeedEntry } from "@/lib/feed";

/**
 * The one decision the page is asking for.
 *
 * It is dark, it has one action, and it says why now in one sentence. The old Today opened
 * with a full-width paper panel holding three complete cards — the brightest object on the
 * screen and the least scannable. This is the replacement: one card, one proof row, one CTA.
 */
export function DecisionHero({ entry, base }: { entry: FeedEntry; base: string }) {
  const target = decisionTarget(entry, base);
  const media = entry.preview.mediaUrl;
  const why = supportLine(entry);
  return (
    <article className="decision-hero" data-kind={entry.preview.kind} data-source={entry.source} data-media={media ? "true" : undefined}>
      <div className="decision-hero-main">
        {entry.eyebrow ? <p className="decision-eyebrow">{entry.eyebrow}</p> : null}
        <h2 className="decision-title">
          <Target href={target.href} external={target.external} title={entry.title}>
            {entry.title}
          </Target>
        </h2>
        {why ? <p className="decision-why">{why}</p> : null}
        {entry.proof?.length ? (
          <ul className="decision-proof" aria-label="The evidence">
            {entry.proof.slice(0, 3).map((proof) => (
              <li key={`${proof.label}:${proof.value}`} className="proof-chip" title={proof.source}>
                <b>{proof.value}</b>
                <span>{proof.label}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="decision-actions">
          <Target href={target.href} external={target.external} className="btn">
            {ctaFor(entry)}
            <span className="btn-arrow" aria-hidden="true">→</span>
          </Target>
        </div>
      </div>
      {media ? (
        <div className="decision-hero-media">
          {entry.preview.mediaKind === "video" ? (
            <video src={`${media}#t=0.5`} controls preload="metadata" playsInline />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media} alt="" loading="lazy" />
          )}
        </div>
      ) : null}
    </article>
  );
}

/** Where the decision leads: its own primary action, never an invented destination. */
export function decisionTarget(entry: FeedEntry, base: string): { href: string; external: boolean } {
  const primary = entry.actions.find((action) => action.variant === "primary") ?? entry.actions[0];
  if (primary) return { href: primary.href, external: Boolean(primary.external) };
  switch (entry.preview.kind) {
    case "numbers":
      return { href: `${base}/analytics`, external: false };
    case "publish":
      return { href: `${base}/content?view=published`, external: false };
    default:
      return { href: `${base}/content?view=waiting`, external: false };
  }
}

const CTA: Record<FeedEntry["preview"]["kind"], string> = {
  newsletter: "Open in HubSpot",
  article: "Review article",
  social: "Review post",
  "page-change": "Review change",
  research: "Review finding",
  numbers: "See the numbers",
  publish: "See what went out",
  message: "Read the message",
};

function ctaFor(entry: FeedEntry): string {
  const primary = entry.actions.find((action) => action.variant === "primary");
  // The entry's own action label is what the link really does; "See the idea" is the one
  // vague label the feed uses, and the board's word for it is a change.
  if (primary) return primary.label === "See the idea" ? "Review change" : primary.label;
  return CTA[entry.preview.kind] ?? "Open it";
}

/**
 * The sentence under the title. The entry's own reason wins; when it has none, the kind gets
 * one plain line about what will happen — never a second copy of the title.
 */
function supportLine(entry: FeedEntry): string | null {
  if (entry.why) return entry.why;
  const lines = entry.preview.lines?.trim().replace(/\s+/g, " ");
  switch (entry.preview.kind) {
    case "article":
      return "Written and checked. It goes live when you approve it.";
    case "newsletter":
      return "Written and laid out in HubSpot. Open it, read it, then send.";
    case "social":
      return lines ? (lines.length > 180 ? `${lines.slice(0, 179).trimEnd()}…` : lines) : "It is written and ready for your page.";
    case "page-change":
      return entry.preview.after ? `${entry.preview.after.slice(0, 180)}` : null;
    default:
      return lines ?? null;
  }
}

function Target({
  href,
  external,
  className,
  title,
  children,
}: {
  href: string;
  external: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return external ? (
    <a className={className} href={href} target="_blank" rel="noreferrer" title={title}>
      {children}
    </a>
  ) : (
    <Link className={className} href={href} title={title}>
      {children}
    </Link>
  );
}
