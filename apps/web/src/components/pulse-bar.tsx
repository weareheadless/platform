import Link from "next/link";
import { feedHref } from "@/lib/feed-links";

/**
 * The week in four facts, one line tall.
 *
 * It replaced four gradient cards that were the largest thing on Today while answering a
 * question nobody had asked first. The numbers still belong on the page — they are what the
 * machine produced — but they sit under the decision, not above it, and each one is a door
 * into the surface that owns it.
 */
export function PulseBar({
  open,
  ready,
  clicks,
  sessions,
  published,
  base,
  siteId,
}: {
  open: number | null;
  ready: number | null;
  clicks: number | null;
  sessions: number | null;
  published: number;
  base: string;
  siteId?: string | null;
}) {
  const value = (n: number | null) => (n === null ? "—" : n.toLocaleString("en-GB"));
  const items = [
    {
      href: `${base}/seo`,
      label: "open",
      value: value(open),
      title: ready === null ? "Search recommendations" : `${ready} ready to act`,
    },
    { href: `${base}/analytics`, label: "clicks", value: value(clicks), title: "Google Search, last 28 days" },
    { href: `${base}/analytics`, label: "sessions", value: value(sessions), title: "Google Analytics, last 28 days" },
    {
      href: `${base}/content?view=published`,
      label: "published",
      value: published.toLocaleString("en-GB"),
      title: "Everything that has gone out",
    },
  ];
  return (
    <nav className="pulse-bar" aria-label="This week in numbers">
      {items.map((item) => (
        <Link key={item.label} className="pulse-item" href={feedHref(base, item.href, siteId)} title={item.title}>
          <b className="pulse-value">{item.value}</b>
          <span className="pulse-label">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}
