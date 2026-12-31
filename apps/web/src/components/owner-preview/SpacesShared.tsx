"use client";

/**
 * Shared contract and small pieces for the owner-preview spaces (Leads, Website, Analytics,
 * Settings).
 *
 * Every record comes from `SpacesData`. These components only arrange it and do the arithmetic
 * (sums, coverage checks). They never fill in a missing value: unknown is shown as unknown, and
 * a link between two records is drawn only when the data names the target id.
 *
 * Routing: the host passes `page` (for example `analytics?days=7` or `settings/connections/ga4?from=leads`)
 * and a `go(page)` callback. A space reads only its own prefix. `?from=` carries the page to return
 * to, so a detail opened from another workspace sends the owner back there.
 */
import type { MouseEvent, ReactNode } from "react";

export type SourceState = "available" | "partial" | "unavailable" | "unconnected";
export type Workspace = "today" | "leads" | "website" | "marketing" | "analytics" | "settings";
export type Role = "administrator" | "member";

export type Connection = {
  id: string;
  name: string;
  state: SourceState;
  /** What the source covers, as recorded ("2 Nov – 30 Dec"); null when not reported. */
  coverage: string | null;
  lastSync: string | null;
  summary: string;
  /** What this means for the owner, shown on the detail page. */
  detail: string;
  feeds: Workspace[];
  recovery: { label: string; requires: Role; effect: string } | null;
  events: { at: string; text: string }[];
};

export type LeadRecord = {
  id: string;
  at: string;
  kind: "contact" | "booking";
  notification: "sent" | "failed" | "queued" | "none";
  /** Message text, only when the source could be read. */
  message: string | null;
  requested: string | null;
  /** Originating page, only when the record carries a verified reference. */
  originPageId: string | null;
  /** True for a sample row that is not an observed record; it is labelled on screen. */
  illustrative?: boolean;
};

export type LeadsData = {
  messagesConnectionId: string;
  notificationsConnectionId: string;
  records: LeadRecord[];
  whereToCheck: string[];
  /** Clearly fictional illustration of a connected inquiry; rendered with a "Fictional" label. */
  example: { question: string; quote: string; note: string; pageId: string | null } | null;
};

export type SitePreview = {
  eyebrow: string;
  headline: string;
  body: string;
  cta: string;
  image: string | null;
  imageAlt: string;
  sections: { title: string; body: string }[];
};

export type SitePage = {
  id: string;
  path: string;
  title: string;
  kind: string;
  /** Sessions over `website.pagesWindow`; null when not measured. */
  sessions: number | null;
  preview: SitePreview;
  attribution: string;
  findings: { source: string; at: string; text: string; approved: boolean }[];
  /** Explicit links recorded for this page. Never inferred from titles. */
  links: { label: string; page: string }[];
};

export type Release = { id: string; at: string; by: string; summary: string; linkedAssignment: string | null };

export type WebsiteData = {
  liveAt: string;
  language: string;
  languages: string[];
  brand: string;
  nav: string[];
  pagesWindow: string;
  pages: SitePage[];
  guidePageId: string | null;
  releases: Release[];
  editorNote: string;
};

export type RangeKey = "7" | "28" | "90";
export type Metric = "clicks" | "impressions" | "sessions" | "views";
export type QueryRow = { id: string; query: string; clicks: number; impressions: number; position: number | null; pageId: string | null; links: { label: string; page: string }[] };
export type PageRow = { path: string; pageId: string | null; sessions: number; views: number };
export type BarRow = { label: string; value: number };

export type AnalyticsData = {
  /** ISO dates, oldest first; every series below is aligned to it. */
  dates: string[];
  search: { connectionId: string; clicks: (number | null)[]; impressions: (number | null)[] };
  site: { connectionId: string; sessions: (number | null)[]; views: (number | null)[] };
  queries: Record<RangeKey, QueryRow[] | null>;
  pages: { window: string; rows: PageRow[] } | null;
  devices: Record<RangeKey, BarRow[] | null>;
  countries: Record<RangeKey, BarRow[] | null>;
  outcomes: { leadsConnectionId: string; note: string };
  /**
   * Set when the daily values are spread from recorded totals for drawing. A total is then shown
   * as recorded only when listed in `totals`, and a change only when listed in `comparisons`;
   * everything else is labelled illustrative and makes no comparison.
   */
  illustrative: { note: string; totals: Partial<Record<RangeKey, Metric[]>>; comparisons: Partial<Record<RangeKey, Metric[]>> } | null;
};

export type StoryRevision = { id: string; number: number; acceptedAt: string; by: string; text: string };
export type Service = {
  id: string;
  name: string;
  schedule: string;
  mode: string;
  lastAttempt: { at: string; outcome: "succeeded" | "failed"; note: string } | null;
  next: string | null;
  page: string;
};

export type SettingsData = {
  profile: { connectionId: string; syncedAt: string | null; fields: { label: string; value: string | null }[] };
  story: { currentId: string; revisions: StoryRevision[]; publishNote: string };
  services: Service[];
};

export type SpacesData = {
  business: { name: string; domain: string };
  asOf: string;
  provenance: string;
  viewer: { role: Role };
  connections: Connection[];
  leads: LeadsData;
  website: WebsiteData;
  analytics: AnalyticsData;
  settings: SettingsData;
};

export type SpaceProps = { path: string[]; query: URLSearchParams; page: string; go: (page: string) => void; data: SpacesData };

export function parsePage(page: string): { path: string[]; query: URLSearchParams } {
  const [route = "", search = ""] = page.replace(/^[#/]+/, "").split("?");
  return { path: route.split("/").filter(Boolean), query: new URLSearchParams(search) };
}

/** Adds `from` so the destination can send the owner back. */
export function withFrom(target: string, from: string): string {
  return `${target}${target.includes("?") ? "&" : "?"}from=${encodeURIComponent(from)}`;
}

const WORKSPACE_NAMES: Record<string, string> = {
  today: "Today",
  leads: "Leads",
  website: "Website",
  marketing: "Marketing",
  analytics: "Analytics",
  settings: "Settings",
};

export function placeName(page: string): string {
  const { path } = parsePage(page);
  const [first = "", second] = path;
  if (first === "settings" && second === "connections") return "data connections";
  if (first === "settings" && second === "story") return "customer story";
  if (first === "marketing" && second === "run") return "the run";
  if (first === "marketing" && second === "opportunities") return "opportunities";
  if (first === "marketing" && second === "research") return "research";
  if (first === "website" && path.length > 1) return "the page";
  if (first === "leads" && path.length > 1) return "the inquiry";
  if (first === "analytics" && path.length > 1) return "the drill-down";
  return WORKSPACE_NAMES[first] ?? "the previous view";
}

/** A real link (keyboard, middle-click, copy) whose click hands the route to the host. */
export function Go({ to, go, className, children, current, label }: { to: string; go: (page: string) => void; className?: string; children: ReactNode; current?: boolean; label?: string }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    go(to);
  };
  return (
    <a href={`#${to}`} className={className} onClick={onClick} aria-current={current ? "page" : undefined} aria-label={label}>
      {children}
    </a>
  );
}

export function Back({ query, fallback, go }: { query: URLSearchParams; fallback: string; go: (page: string) => void }) {
  const from = query.get("from");
  const target = from && from.length < 300 ? from : fallback;
  return (
    <Go to={target} go={go} className="ws-back">
      ← Back to {placeName(target)}
    </Go>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="ws-eyebrow">{children}</p>;
}

const STATE_COPY: Record<SourceState, { text: string; tone: string; mark: string }> = {
  available: { text: "Available", tone: "ok", mark: "✓" },
  partial: { text: "Partial", tone: "warn", mark: "!" },
  unavailable: { text: "Unavailable", tone: "bad", mark: "!" },
  unconnected: { text: "Not connected", tone: "muted", mark: "–" },
};

export function StateBadge({ state }: { state: SourceState }) {
  const copy = STATE_COPY[state];
  return (
    <span className="ws-badge" data-tone={copy.tone}>
      <span aria-hidden="true">{copy.mark}</span> {copy.text}
    </span>
  );
}

export function stateMark(state: SourceState) {
  return STATE_COPY[state];
}

export function connection(data: SpacesData, id: string): Connection | null {
  return data.connections.find((item) => item.id === id) ?? null;
}

export function sitePage(data: SpacesData, id: string | null): SitePage | null {
  if (!id) return null;
  return data.website.pages.find((item) => item.id === id) ?? null;
}

export function formatNumber(value: number | null): string {
  return value === null ? "Unknown" : value.toLocaleString("en-US");
}

export function shortDay(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function Provenance({ data }: { data: SpacesData }) {
  return <p className="ws-provenance">{data.provenance}</p>;
}

export function Missing({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ws-missing">
      <h1>{title}</h1>
      {children}
    </div>
  );
}
