import Link from "next/link";
import type { ReactNode } from "react";

import "@/components/owner-preview/spaces.css";
import { Chart } from "@/components/owner-preview/SpacesAnalytics";
import { requireAccess } from "@/lib/auth";
import {
  compare,
  dailySeries,
  daysOf,
  recordedDays,
  sumRecorded,
  windowsEnding,
  windowsForRange,
  type Change,
  type Coverage,
  type DayWindow,
  type Measured,
} from "@/lib/analytics-windows";
import { db } from "@/lib/db";
import { readAnalytics, CrawlSeoHttpError, type AnalyticsDay, type SearchAnalytics, type SearchRow } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

const RANGES = [
  { days: 7, label: "7 days" },
  { days: 28, label: "28 days" },
  { days: 90, label: "90 days" },
] as const;

type Totals = { clicks: number; impressions: number; position: number | null };

function aggregate(rows: SearchRow[]): Totals {
  let clicks = 0;
  let impressions = 0;
  let weighted = 0;
  let weight = 0;
  for (const row of rows) {
    clicks += Number.isFinite(row.clicks) ? row.clicks : 0;
    impressions += Number.isFinite(row.impressions) ? row.impressions : 0;
    if (typeof row.position === "number" && Number.isFinite(row.position) && row.impressions > 0) {
      weighted += row.position * row.impressions;
      weight += row.impressions;
    }
  }
  return { clicks, impressions, position: weight ? weighted / weight : null };
}

/**
 * The window's own total, never the sum of a bounded list.
 *
 * A read older than the rollup carries only ranked rows, and those are the top of the window:
 * adding them up undercounts (a real site with 216 clicks in 28 days showed 32). The sum of rows
 * is kept only as that older read's answer; it is marked inexact, so no change is computed from it
 * and the footer says which one was used.
 */
function totalsOf(section: SearchAnalytics["gsc"]): Totals & { exact: boolean } {
  if (section.totals) return { ...section.totals, exact: true };
  return { ...aggregate(section.pages.length ? section.pages : section.queries), exact: false };
}

function groupBy(rows: SearchRow[], key: "query" | "url") {
  const map = new Map<string, { clicks: number; impressions: number; weighted: number; weight: number }>();
  for (const row of rows) {
    const label = row[key] ?? "";
    if (!label) continue;
    const entry = map.get(label) ?? { clicks: 0, impressions: 0, weighted: 0, weight: 0 };
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    if (typeof row.position === "number" && row.impressions > 0) {
      entry.weighted += row.position * row.impressions;
      entry.weight += row.impressions;
    }
    map.set(label, entry);
  }
  return [...map.entries()]
    .map(([label, value]) => ({ label, ...value, position: value.weight ? value.weighted / value.weight : null }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
}

function groupDimension(rows: SearchRow[], key: "device" | "country") {
  const map = new Map<string, number>();
  for (const row of rows) {
    const label = (row[key] ?? "Not set").replace(/^\(not set\)$/i, "Not set");
    map.set(label, (map.get(label) ?? 0) + (Number.isFinite(row.clicks) ? row.clicks : 0));
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
}

function formatDay(value: string | null | undefined): string {
  if (!value) return "Not yet";
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function formatRange(window: DayWindow | { first: string | null; last: string | null }): string {
  const [first, last] = "start" in window ? [window.start, window.end] : [window.first, window.last];
  return first && last ? `${formatDay(first)} – ${formatDay(last)}` : "no days";
}

function formatNumber(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("en-GB");
}

/** A stored URL becomes the path a person recognises; an encoded slug is decoded for reading. */
function prettyPath(url: string): string {
  const path = pagePath(url) || url;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function formatPct(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function connectionNote(section: SearchAnalytics["gsc"] | SearchAnalytics["ga4"], label: string) {
  if (section.connection.status === "connected") return null;
  const status = section.connection.status;
  if (status === "unconnected") return `${label} is not connected for this site yet.`;
  if (status === "needs_reauth") return `${label} needs to be reconnected.`;
  if (status === "revoked") return `${label} access was revoked.`;
  if (status === "ambiguous") return `${label} has more than one Google grant attached, so no property was chosen.`;
  return `${label} is currently unavailable.`;
}

const STATUS_LABEL: Record<string, string> = {
  connected: "Connected",
  unconnected: "Not connected",
  needs_reauth: "Needs reconnecting",
  revoked: "Access revoked",
  ambiguous: "Property not chosen",
};

function Delta({ change, compared, inverse }: { change: Change; compared: string; inverse?: boolean }) {
  if (change.value === null || !Number.isFinite(change.value)) {
    return <span className="ws-delta" data-tone="muted">{change.reason}</span>;
  }
  const pct = Math.abs(change.value * 100).toFixed(1);
  const flat = Math.abs(change.value * 100) < 0.05;
  const good = inverse ? change.value < 0 : change.value > 0;
  const word = flat ? "unchanged" : change.value > 0 ? "up" : "down";
  return (
    <span className="ws-delta" data-tone={flat ? "muted" : good ? "ok" : "bad"} aria-label={`${word} ${pct} per cent against ${compared}`}>
      <span aria-hidden="true">{flat ? "·" : change.value > 0 ? "▲" : "▼"}</span> {pct}% vs {compared}
    </span>
  );
}

function Kpi({ label, value, measured, change, compared, source, href, inverse }: {
  label: string;
  value: string;
  measured: Measured;
  change: Change;
  compared: string;
  source: string;
  href: string;
  inverse?: boolean;
}) {
  return (
    <Link className="ws-kpi" href={href}>
      <span className="ws-eyebrow">{label}</span>
      <b>{value}</b>
      <Delta change={change} compared={compared} inverse={inverse} />
      <small>{source} · {measured.recorded} of {measured.days} days recorded{inverse ? " · lower is better" : ""}</small>
    </Link>
  );
}

function Bars({ eyebrow, title, rows, note }: { eyebrow: string; title: string; rows: { label: string; value: number; detail?: string }[]; note?: string }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <div className="ws-card ws-tight">
      <p className="ws-eyebrow">{eyebrow}</p>
      <h3 className="ws-h3">{title}</h3>
      {rows.length ? (
        <ul className="ws-bars">
          {rows.map((row) => (
            <li key={row.label}>
              <span>{row.label}{row.detail ? <small className="ws-muted"> · {row.detail}</small> : null}</span>
              <span className="ws-bar-track" aria-hidden="true"><span style={{ width: `${(row.value / max) * 100}%` }} /></span>
              <b>{formatNumber(row.value)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ws-empty">Not recorded.</p>
      )}
      {note ? <p className="ws-muted ws-small">{note}</p> : null}
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="ws-root">
      <section className="ws-space ws-analytics" aria-labelledby="ws-analytics-title">{children}</section>
    </div>
  );
}

function Missing({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Frame>
      <p className="ws-eyebrow">Analytics</p>
      <h1 id="ws-analytics-title" className="ws-title">Analytics</h1>
      <div className="ws-missing">
        <h2 className="ws-h3">{title}</h2>
        {children}
      </div>
    </Frame>
  );
}

function measuredOf(values: (number | null)[], exact: boolean, total?: number | null): Measured {
  const recorded = values.filter((value) => value !== null).length;
  return { total: total === undefined ? sumRecorded(values) : total, recorded, days: values.length, exact };
}

function ratio(top: Measured, bottom: Measured, exact: boolean): Measured {
  return {
    total: top.total !== null && bottom.total ? top.total / bottom.total : null,
    recorded: Math.min(top.recorded, bottom.recorded),
    days: top.days,
    exact,
  };
}

export default async function AnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const days = RANGES.some((range) => String(range.days) === query.days) ? Number(query.days) : 28;
  const base = `/c/${customerId}`;

  if (customerId === "all") {
    return (
      <Missing title="Choose a customer">
        <p className="ws-muted">Choose a customer to see their search and site measurements.</p>
      </Missing>
    );
  }

  const database = await db();
  const [refs, customer] = await Promise.all([
    readCrawlseoRefs(database, customerId),
    database.prepare("SELECT domain FROM customers WHERE id = ?1").bind(customerId).first<{ domain: string | null }>(),
  ]);
  const projectId = refs.project ?? undefined;
  const domain = customer?.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");

  if (!projectId) {
    return (
      <Missing title="Search data is not connected">
        <p className="ws-muted">This account has no CrawlSEO project yet, so there are no measurements to read. Recommendations and Analytics both start from that connection.</p>
        <div className="ws-actions"><Link className="ws-ghost" href={`${base}/settings#connections`}>Open connections →</Link></div>
      </Missing>
    );
  }

  const { current: window, previous: before } = windowsForRange(days);
  let current: SearchAnalytics;
  let previous: SearchAnalytics | null = null;
  try {
    [current, previous] = await Promise.all([
      readAnalytics(projectId, { startDate: window.start, endDate: window.end }),
      // A comparison that cannot be read is no comparison: it never becomes a zero baseline.
      readAnalytics(projectId, { startDate: before.start, endDate: before.end }).catch(() => null),
    ]);
  } catch (error) {
    // A refusal is a state of the connection, not a bad moment at the other end: no reload
    // advice, and nothing drawn in its place.
    const refused = error instanceof CrawlSeoHttpError && error.refused;
    return (
      <Missing title={refused ? "Search measurements are not connected for this site yet" : "Measurements could not be read"}>
        <p className="ws-muted">
          {refused
            ? "CrawlSEO holds this site's project but nothing is measuring it, so there is no search or site history to read. Nothing has been replaced with a zero or an estimate."
            : "CrawlSEO did not answer just now. Nothing has been replaced with a zero or an estimate. Reload to try again."}
        </p>
        <div className="ws-actions"><Link className="ws-ghost" href={`${base}/settings#connections`}>Connection details →</Link></div>
      </Missing>
    );
  }
  const unreadComparison = previous ? undefined : "The comparison period could not be read. No comparison made.";

  /* Search Console: the selected window, day by day, recorded where the source reports coverage. */
  const gscCoverages: Coverage[] = [current.gsc.coverage, previous?.gsc.coverage];
  const gscAvailable = current.gsc.status === "available";
  const gscRows = current.gsc.pages.length ? current.gsc.pages : current.gsc.queries;
  /* Only the daily rollup gives a day's total; ranked rows are the top of the window, so an older read draws no line. */
  const hasDaily = Boolean(current.gsc.daily?.length);
  const searchSeries = (section: SearchAnalytics["gsc"], span: DayWindow, key: "clicks" | "impressions") =>
    dailySeries(span, section.daily ?? [], (row) => row[key], gscCoverages);
  const dates = daysOf(window);
  const noDays = dates.map(() => null);
  const search = totalsOf(current.gsc);
  const searchBefore = previous ? totalsOf(previous.gsc) : null;
  const clickValues = gscAvailable && hasDaily ? searchSeries(current.gsc, window, "clicks") : noDays;
  const impressionValues = gscAvailable && hasDaily ? searchSeries(current.gsc, window, "impressions") : noDays;
  const searchCover = recordedDays(window, gscAvailable ? gscCoverages : []);
  const searchBeforeCover = recordedDays(before, previous && previous.gsc.status === "available" ? gscCoverages : []);
  const covered = (cover: { recorded: number; days: number }, total: number | null, exact: boolean): Measured => ({
    total: cover.recorded ? total : null,
    recorded: cover.recorded,
    days: cover.days,
    exact,
  });
  const clicks = covered(searchCover, search.clicks, search.exact);
  const impressions = covered(searchCover, search.impressions, search.exact);
  const clicksBefore = searchBefore ? covered(searchBeforeCover, searchBefore.clicks, searchBefore.exact) : null;
  const impressionsBefore = searchBefore ? covered(searchBeforeCover, searchBefore.impressions, searchBefore.exact) : null;
  const ctr = ratio(clicks, impressions, search.exact);
  const ctrBefore = clicksBefore && impressionsBefore ? ratio(clicksBefore, impressionsBefore, clicksBefore.exact) : null;
  const position = covered(searchCover, search.position, search.exact);
  const positionBefore = searchBefore ? covered(searchBeforeCover, searchBefore.position, searchBefore.exact) : null;
  const compared = formatRange(before);

  const queries = groupBy(current.gsc.queries, "query");
  const pages = groupBy(current.gsc.pages, "url");
  const devices = current.gsc.devices?.length
    ? current.gsc.devices.map((row) => ({ label: row.device.replace(/^\(not set\)$/i, "Not set") || "Not set", value: row.clicks }))
    : groupDimension(current.gsc.queries, "device");
  const countries = current.gsc.countries?.length
    ? current.gsc.countries.map((row) => ({ label: row.country.replace(/^\(not set\)$/i, "Not set") || "Not set", value: row.clicks }))
    : groupDimension(current.gsc.queries, "country");
  const queryTerms = current.gsc.terms?.queries;
  const pageTerms = current.gsc.terms?.pages;

  /*
   * Google Analytics: the saved history ends on its own day. The window ends there rather than
   * draw days nobody measured, and the comparison is the equally long window just before it, so
   * the two always line up. Both reads' days are pooled: the shifted window may begin in the
   * earlier read.
   */
  const history = current.ga4.history;
  const gaCoverages: Coverage[] = [history?.coverage, previous?.ga4.history?.coverage];
  const gaPool: AnalyticsDay[] = [...(history?.daily ?? [])];
  const seen = new Set(gaPool.map((row) => row.date.slice(0, 10)));
  for (const row of previous?.ga4.history?.daily ?? []) if (!seen.has(row.date.slice(0, 10))) gaPool.push(row);
  const gaHasHistory = Boolean(history?.daily?.length);
  const gaCoverageEnd = history?.coverage.endDate?.slice(0, 10);
  const gaEnd = gaCoverageEnd && gaCoverageEnd < window.end ? gaCoverageEnd : window.end;
  const { current: gaWindow, previous: gaBefore } = gaEnd === window.end ? { current: window, previous: before } : windowsEnding(gaEnd, days);
  const gaDates = daysOf(gaWindow);
  const gaSeries = (span: DayWindow, pick: (row: AnalyticsDay) => number) =>
    gaHasHistory ? dailySeries(span, gaPool, pick, gaCoverages) : daysOf(span).map(() => null);
  const sessionValues = gaSeries(gaWindow, (row) => row.sessions);
  const viewValues = gaSeries(gaWindow, (row) => row.screenPageViews);
  const userValues = gaSeries(gaWindow, (row) => row.activeUsers);
  const weekly = current.ga4.data?.current_week;
  /* Without daily history there is only the source's latest week; it is shown as that week, and no change is computed from it. */
  const weeklyOnly = !gaHasHistory && Boolean(weekly);
  const weeklyReason = "Only the latest measured week was read, not this window. No comparison made.";
  const gaMeasure = (values: (number | null)[], weeklyValue: number | undefined): Measured =>
    weeklyOnly ? { total: weeklyValue ?? null, recorded: 0, days: values.length, exact: false } : measuredOf(values, true);
  const sessions = gaMeasure(sessionValues, weekly?.sessions);
  const users = gaMeasure(userValues, weekly?.activeUsers);
  const views = gaMeasure(viewValues, weekly?.screenPageViews);
  const gaPrev = (pick: (row: AnalyticsDay) => number) => (gaHasHistory ? measuredOf(gaSeries(gaBefore, pick), true) : null);
  const gaChange = (now: Measured, then: Measured | null) =>
    weeklyOnly ? { value: null, reason: weeklyReason } : compare(now, then, unreadComparison);
  const gaCompared = formatRange(gaBefore);
  const gaBeforeCover = recordedDays(gaBefore, gaHasHistory ? gaCoverages : []);

  const channels = (history?.channels ?? []).map((row) => ({ label: row.channel, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const gaDevices = (history?.devices ?? []).map((row) => ({ label: row.device, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const gaCountries = (history?.countries ?? []).map((row) => ({ label: row.country, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const events = (history?.events ?? []).map((row) => ({ label: row.event, value: row.count }));
  const gaPages = (history?.pages ?? []).map((row) => ({ label: prettyPath(row.path), value: row.views, detail: `${formatNumber(row.sessions)} sessions` }));
  const historyWindow = history?.coverage ? `${formatDay(history.coverage.startDate)} – ${formatDay(history.coverage.endDate)}` : "window not reported";

  const gscConnected = current.gsc.connection.status === "connected" || gscAvailable;
  const gaConnected = current.ga4.connection.status === "connected" || current.ga4.status === "available";
  const gscNote = connectionNote(current.gsc, "Search Console");
  const gaNote = connectionNote(current.ga4, "Google Analytics");
  const observed = current.gsc.observedAt ?? current.ga4.observedAt;
  const clickChange = compare(clicks, clicksBefore, unreadComparison);
  const headline = clickChange.value !== null && Math.abs(clickChange.value) >= 0.0005
    ? `Search clicks ${clickChange.value < 0 ? "fell" : "rose"} against the previous ${days} days.`
    : "Search and site activity.";
  const gaRecordedNote = weeklyOnly
    ? `latest measured week${current.ga4.coverage ? ` (${formatDay(current.ga4.coverage.startDate)} – ${formatDay(current.ga4.coverage.endDate)})` : ""}`
    : `${sessions.recorded} of ${sessions.days} days recorded`;
  const sources = [
    {
      name: "Search Console",
      section: current.gsc,
      selected: `${formatRange(window)}`,
      selectedCover: searchCover,
      comparison: compared,
      comparisonCover: searchBeforeCover,
      comparisonRead: Boolean(previous),
    },
    {
      name: "Google Analytics",
      section: current.ga4,
      selected: `${formatRange(gaWindow)}`,
      selectedCover: weeklyOnly ? { recorded: 0, days: gaDates.length } : { recorded: sessions.recorded, days: sessions.days },
      comparison: gaCompared,
      comparisonCover: gaBeforeCover,
      comparisonRead: Boolean(previous) || gaBeforeCover.recorded > 0,
    },
  ];

  return (
    <Frame>
      <div className="ws-bar ws-bar-top">
        <div>
          <p className="ws-eyebrow">Analytics · {formatRange(window)}{domain ? ` · ${domain}` : ""}{observed ? ` · measured ${formatDay(observed)}` : ""}</p>
          <h1 id="ws-analytics-title" className="ws-title">{headline}</h1>
        </div>
        <span className="ws-segmented" role="group" aria-label="Reporting window">
          {RANGES.map((range) => (
            <Link key={range.days} href={`${base}/analytics?days=${range.days}`} aria-current={range.days === days ? "page" : undefined}>
              {range.label}
            </Link>
          ))}
        </span>
      </div>

      <a className="ws-coverage-strip" href="#coverage">
        <span className="ws-strip-row">
          <span className="ws-strip-label">Selected · {formatRange(window)}</span>
          <span><b>Search Console</b> {searchCover.recorded} of {searchCover.days} days recorded</span>
          <span><b>Google Analytics</b> {formatRange(gaWindow)} · {gaRecordedNote}</span>
        </span>
        <span className="ws-strip-row ws-strip-compare">
          <span className="ws-strip-label">Compared with · {compared}</span>
          <span>Search Console {previous ? `${searchBeforeCover.recorded} of ${searchBeforeCover.days} days recorded` : "not read"}</span>
          <span>Google Analytics {gaCompared} · {weeklyOnly ? "not compared" : `${gaBeforeCover.recorded} of ${gaBeforeCover.days} days recorded`}</span>
          <span className="ws-strip-link">Coverage details →</span>
        </span>
      </a>

      <div className="ws-kpis" aria-label="Headline measurements">
        <Kpi label="Clicks" value={formatNumber(clicks.total)} measured={clicks} change={clickChange} compared={compared} source="Google Search" href="#queries" />
        <Kpi label="Impressions" value={formatNumber(impressions.total)} measured={impressions} change={compare(impressions, impressionsBefore, unreadComparison)} compared={compared} source="Google Search" href="#queries" />
        <Kpi label="CTR" value={formatPct(ctr.total)} measured={ctr} change={compare(ctr, ctrBefore, unreadComparison)} compared={compared} source="Google Search" href="#queries" />
        <Kpi label="Average position" value={position.total === null ? "—" : position.total.toFixed(1)} measured={position} change={compare(position, positionBefore, unreadComparison)} compared={compared} source="Google Search" href="#queries" inverse />
        <Kpi label="Sessions" value={formatNumber(sessions.total)} measured={sessions} change={gaChange(sessions, gaPrev((row) => row.sessions))} compared={gaCompared} source={weeklyOnly ? "On-site · latest week" : "On-site"} href="#onsite" />
        <Kpi label="Users" value={formatNumber(users.total)} measured={users} change={gaChange(users, gaPrev((row) => row.activeUsers))} compared={gaCompared} source={weeklyOnly ? "On-site · latest week" : "On-site"} href="#onsite" />
        <Kpi label="Page views" value={formatNumber(views.total)} measured={views} change={gaChange(views, gaPrev((row) => row.screenPageViews))} compared={gaCompared} source={weeklyOnly ? "On-site · latest week" : "On-site"} href="#onsite" />
      </div>

      {!gscConnected && gscNote ? (
        <div className="ws-alert"><p>{gscNote} Search totals and query rows stay empty until it is connected.</p><Link href={`${base}/settings#connections`}>Connection details →</Link></div>
      ) : null}
      {!gaConnected && gaNote ? (
        <div className="ws-alert"><p>{gaNote} On-site sessions and page views stay empty until it is connected.</p><Link href={`${base}/settings#connections`}>Connection details →</Link></div>
      ) : null}

      <div className="ws-card">
        <p className="ws-eyebrow">Outcomes</p>
        <h2 className="ws-h3">Did visits produce inquiries?</h2>
        <p className="ws-muted">These measurements show search interest and visits. They do not show that a page or a change caused an inquiry. Leads shows what the website&apos;s forms recorded, and for which days.</p>
        <div className="ws-actions">
          <Link className="ws-ghost" href={`${base}/leads`}>Check lead coverage →</Link>
          <Link className="ws-ghost" href={`${base}/seo`}>Recommendations →</Link>
          <Link className="ws-ghost" href={`${base}/updates`}>Market research →</Link>
        </div>
      </div>

      <section id="search-performance" aria-labelledby="ws-search-title">
        <div className="ws-bar">
          <h2 id="ws-search-title" className="ws-h2">Search performance</h2>
          <p className="ws-muted ws-small">
            Google Search Console ·{" "}
            {queryTerms && pageTerms
              ? `${formatNumber(queryTerms.total)} queries · ${formatNumber(pageTerms.total)} pages`
              : `${gscRows.length.toLocaleString("en-GB")} rows`}
            {" · "}<Link href={`${base}/seo`}>What to change →</Link>
          </p>
        </div>
        {gscAvailable && !hasDaily && gscRows.length ? (
          <p className="ws-card ws-muted">This read carries only ranked rows, not daily totals, so no daily line is drawn{search.exact ? "" : " and the totals are the top of the window, not all of it"}.</p>
        ) : (
          <div className="ws-grid-2">
            <Chart title="Clicks" unit="clicks" illustrative={null} dates={dates} values={clickValues} />
            <Chart title="Impressions" unit="impressions" illustrative={null} dates={dates} values={impressionValues} />
          </div>
        )}
      </section>

      <div className="ws-grid-2">
        <section id="queries" className="ws-card" aria-labelledby="ws-queries-title">
          <p className="ws-eyebrow">What people searched</p>
          <div className="ws-bar">
            <h3 id="ws-queries-title" className="ws-h3">Queries</h3>
            <span className="ws-muted ws-small">
              {queryTerms
                ? (queryTerms.shown < queryTerms.total ? `top ${formatNumber(queryTerms.shown)} of ${formatNumber(queryTerms.total)}` : `${formatNumber(queryTerms.total)} terms`)
                : `${queries.length.toLocaleString("en-GB")} terms`}
            </span>
          </div>
          {queries.length ? (
            <div className="ws-table">
              <table>
                <thead><tr><th scope="col">Query</th><th scope="col">Clicks</th><th scope="col">Impr.</th><th scope="col">CTR</th><th scope="col">Pos.</th></tr></thead>
                <tbody>
                  {queries.slice(0, 12).map((row) => (
                    <tr key={row.label}>
                      <th scope="row">{row.label}</th>
                      <td>{formatNumber(row.clicks)}</td>
                      <td>{formatNumber(row.impressions)}</td>
                      <td>{row.impressions ? formatPct(row.clicks / row.impressions) : "—"}</td>
                      <td>{row.position === null ? "—" : row.position.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="ws-empty">No query rows were recorded in this window.</p>}
          <p className="ws-small"><Link href={`${base}/seo`}>Open recommendations →</Link></p>
        </section>

        <section id="pages" className="ws-card" aria-labelledby="ws-pages-title">
          <p className="ws-eyebrow">Where search landed</p>
          <div className="ws-bar">
            <h3 id="ws-pages-title" className="ws-h3">Pages</h3>
            <span className="ws-muted ws-small">
              {pageTerms
                ? (pageTerms.shown < pageTerms.total ? `top ${formatNumber(pageTerms.shown)} of ${formatNumber(pageTerms.total)}` : `${formatNumber(pageTerms.total)} pages`)
                : `${pages.length.toLocaleString("en-GB")} pages`}
            </span>
          </div>
          {pages.length ? (
            <div className="ws-table">
              <table>
                <thead><tr><th scope="col">Page</th><th scope="col">Clicks</th><th scope="col">Impr.</th><th scope="col">Pos.</th></tr></thead>
                <tbody>
                  {pages.slice(0, 12).map((row) => (
                    <tr key={row.label}>
                      <th scope="row"><span className="ws-path">{prettyPath(row.label)}</span></th>
                      <td>{formatNumber(row.clicks)}</td>
                      <td>{formatNumber(row.impressions)}</td>
                      <td>{row.position === null ? "—" : row.position.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="ws-empty">No page rows were recorded in this window.</p>}
          <p className="ws-small"><Link href={`${base}/website`}>Edit the site →</Link></p>
        </section>
      </div>

      <div className="ws-grid-2">
        <Bars eyebrow="Search Console" title="Devices" rows={devices.slice(0, 5)} note="Clicks on the queries Google names; Google withholds some, so this is a subset of the site total." />
        <Bars eyebrow="Search Console" title="Countries" rows={countries.slice(0, 5)} note="Clicks on the queries Google names; Google withholds some, so this is a subset of the site total." />
      </div>

      <section id="onsite" aria-labelledby="ws-onsite-title">
        <div className="ws-bar">
          <h2 id="ws-onsite-title" className="ws-h2">On-site behaviour</h2>
          <p className="ws-muted ws-small">
            Google Analytics · {formatRange(gaWindow)}{gaEnd !== window.end ? ` (history recorded through ${formatDay(gaEnd)})` : ""}
            {current.ga4.propertyId ? ` · ${current.ga4.propertyId}` : ""}{" · "}<Link href={`${base}/website`}>Edit the site →</Link>
          </p>
        </div>
        <div className="ws-grid-2">
          <Chart title="Sessions" unit="sessions" illustrative={null} dates={gaDates} values={sessionValues} />
          <Chart title="Page views" unit="views" illustrative={null} dates={gaDates} values={viewValues} />
        </div>
        {weeklyOnly ? <p className="ws-muted ws-small">No daily history is saved yet; the cards show the latest measured week.</p> : null}
      </section>

      <p className="ws-muted ws-small">The reports below are Google Analytics&apos;s saved history ({historyWindow}); they do not follow the range above.</p>
      <div className="ws-grid-2">
        <Bars eyebrow={`Google Analytics · ${historyWindow}`} title="Channels" rows={channels.slice(0, 7)} />
        <Bars eyebrow={`Google Analytics · ${historyWindow}`} title="Devices" rows={gaDevices.slice(0, 5)} />
        <Bars eyebrow={`Google Analytics · ${historyWindow}`} title="Countries" rows={gaCountries.slice(0, 5)} />
        <Bars eyebrow={`Google Analytics · ${historyWindow}`} title="Top pages" rows={gaPages.slice(0, 8)} />
        <Bars eyebrow={`Google Analytics · ${historyWindow}`} title="Events" rows={events.slice(0, 8)} />
      </div>

      <section id="coverage" className="ws-card" aria-labelledby="ws-coverage-title">
        <p className="ws-eyebrow">Coverage</p>
        <h2 id="ws-coverage-title" className="ws-h3">Which days are recorded</h2>
        <p className="ws-muted">A change is shown only when every selected day and every day of the comparison period are recorded, the totals are the source&apos;s own window totals, and the comparison period had activity. Otherwise the card says why no change is given.</p>
        <div className="ws-table">
          <table>
            <thead>
              <tr><th scope="col">Source</th><th scope="col">State</th><th scope="col">Selected</th><th scope="col">Recorded</th><th scope="col">Compared with</th><th scope="col">Recorded</th><th scope="col">Last sync</th></tr>
            </thead>
            <tbody>
              {sources.map((source) => (
                <tr key={source.name}>
                  <th scope="row">{source.name}</th>
                  <td>{STATUS_LABEL[source.section.connection.status] ?? source.section.connection.status}</td>
                  <td>{source.selected}</td>
                  <td>{source.selectedCover.recorded}/{source.selectedCover.days}</td>
                  <td>{source.comparison}</td>
                  <td>{source.comparisonRead ? `${source.comparisonCover.recorded}/${source.comparisonCover.days}` : "Not read"}</td>
                  <td>{formatDay(source.section.latestSync.observedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="ws-small"><Link href={`${base}/settings#connections`}>Connection details →</Link></p>
      </section>

      <footer className="ws-provenance">
        <p>
          Search totals are {search.exact ? "the source's own sums over every row in the window" : "summed over the ranked rows this read carries"}; the query and page tables are rankings of the top{" "}
          {formatNumber(Math.max(queryTerms?.shown ?? 0, pageTerms?.shown ?? 0) || gscRows.length)} and say how many there are.
          Nothing is estimated or filled in: a day the source has not recorded is left as a gap.
          {current.ga4.latestSync.observedAt ? ` Analytics synced ${formatDay(current.ga4.latestSync.observedAt)}.` : ""}
          {current.gsc.latestSync.observedAt ? ` Search synced ${formatDay(current.gsc.latestSync.observedAt)}.` : ""}
        </p>
        <p>
          {current.gsc.coverage ? `Search coverage ${formatDay(current.gsc.coverage.startDate)} → ${formatDay(current.gsc.coverage.endDate)}.` : "Search coverage is not reported."}{" "}
          {history?.coverage ? `Analytics coverage ${formatDay(history.coverage.startDate)} → ${formatDay(history.coverage.endDate)}.` : current.ga4.coverage ? `Analytics coverage ${formatDay(current.ga4.coverage.startDate)} → ${formatDay(current.ga4.coverage.endDate)}.` : "Analytics coverage is not reported."}
          {gaEnd !== window.end ? ` Analytics reads ${formatRange(gaWindow)} because its saved history ends ${formatDay(gaEnd)}; it is compared with ${gaCompared}.` : ""}
        </p>
      </footer>
    </Frame>
  );
}
