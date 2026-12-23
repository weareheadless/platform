import Link from "next/link";
import "./analytics-workspace.css";

import { BarList, TrendChart, type TrendSeries } from "@/components/analytics-charts";
import { Kpi } from "@/components/analytics-kpi";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readAnalytics, CrawlSeoHttpError, type AnalyticsDay, type SearchAnalytics, type SearchRow } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readBindings } from "@/lib/views";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

const RANGES = [
  { days: 7, label: "7 days" },
  { days: 28, label: "28 days" },
  { days: 90, label: "90 days" },
] as const;

type Totals = { clicks: number; impressions: number; position: number | null };

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function windowFor(days: number) {
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  const previousEnd = new Date(start);
  previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
  const previousStart = new Date(previousEnd);
  previousStart.setUTCDate(previousStart.getUTCDate() - (days - 1));
  return {
    start: isoDay(start),
    end: isoDay(end),
    previousStart: isoDay(previousStart),
    previousEnd: isoDay(previousEnd),
  };
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return out;
  for (let guard = 0; cursor <= last && guard < 400; guard += 1) {
    out.push(isoDay(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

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
 * is kept only as that older read's answer, which is why the footer says which one was used.
 */
function totalsOf(section: SearchAnalytics["gsc"]): Totals {
  if (section.totals) return section.totals;
  return aggregate(section.pages.length ? section.pages : section.queries);
}

function dailyFromSeries(series: { date: string; clicks: number; impressions: number }[], dates: string[]) {
  const byDate = new Map(series.map((row) => [row.date, row]));
  return {
    clicks: dates.map((date) => byDate.get(date)?.clicks ?? 0),
    impressions: dates.map((date) => byDate.get(date)?.impressions ?? 0),
  };
}

function dailySearch(rows: SearchRow[], dates: string[]): { clicks: number[]; impressions: number[] } {
  const byDate = new Map<string, { clicks: number; impressions: number }>();
  for (const row of rows) {
    if (!row.date) continue;
    const entry = byDate.get(row.date) ?? { clicks: 0, impressions: 0 };
    entry.clicks += Number.isFinite(row.clicks) ? row.clicks : 0;
    entry.impressions += Number.isFinite(row.impressions) ? row.impressions : 0;
    byDate.set(row.date, entry);
  }
  return {
    clicks: dates.map((date) => byDate.get(date)?.clicks ?? 0),
    impressions: dates.map((date) => byDate.get(date)?.impressions ?? 0),
  };
}

function dailySite(daily: AnalyticsDay[], dates: string[]): { sessions: number[]; views: number[]; users: number[] } {
  const byDate = new Map(daily.map((row) => [row.date, row]));
  return {
    sessions: dates.map((date) => byDate.get(date)?.sessions ?? 0),
    views: dates.map((date) => byDate.get(date)?.screenPageViews ?? 0),
    users: dates.map((date) => byDate.get(date)?.activeUsers ?? 0),
  };
}

function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return ((current - previous) / previous) * 100;
}

function groupQueries(rows: SearchRow[]) {
  const map = new Map<string, { clicks: number; impressions: number; weighted: number; weight: number }>();
  for (const row of rows) {
    const key = row.query ?? "";
    if (!key) continue;
    const entry = map.get(key) ?? { clicks: 0, impressions: 0, weighted: 0, weight: 0 };
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    if (typeof row.position === "number" && row.impressions > 0) {
      entry.weighted += row.position * row.impressions;
      entry.weight += row.impressions;
    }
    map.set(key, entry);
  }
  return [...map.entries()]
    .map(([label, value]) => ({ label, ...value, position: value.weight ? value.weighted / value.weight : null }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
}

function groupPages(rows: SearchRow[]) {
  const map = new Map<string, { clicks: number; impressions: number; weighted: number; weight: number }>();
  for (const row of rows) {
    const key = row.url ?? "";
    if (!key) continue;
    const entry = map.get(key) ?? { clicks: 0, impressions: 0, weighted: 0, weight: 0 };
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    if (typeof row.position === "number" && row.impressions > 0) {
      entry.weighted += row.position * row.impressions;
      entry.weight += row.impressions;
    }
    map.set(key, entry);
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

function formatNumber(value: number): string {
  return value.toLocaleString("en-GB");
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
      <>
        <header className="head analytics-head"><h1>Analytics</h1></header>
        <p className="empty big">Choose a customer to see their search and site measurements.</p>
      </>
    );
  }

  const database = await db();
  const [bindings, customer] = await Promise.all([
    readBindings(database, customerId),
    database.prepare("SELECT domain FROM customers WHERE id = ?1").bind(customerId).first<{ domain: string | null }>(),
  ]);
  const projectId = (await readCrawlseoRefs(database, customerId)).project ?? undefined;
  const domain = customer?.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");

  if (!projectId) {
    return (
      <>
        <header className="head analytics-head"><h1>Analytics</h1></header>
        <section className="analytics-missing">
          <h2>Search data is not connected</h2>
          <p>This account has no CrawlSEO project yet, so there are no measurements to read. Recommendations and Analytics both start from that connection.</p>
          <Link className="btn" href={`${base}/settings`}>Open settings <span className="btn-arrow">↗</span></Link>
        </section>
      </>
    );
  }

  const window = windowFor(days);
  let current: SearchAnalytics;
  let previous: SearchAnalytics | null = null;
  try {
    [current, previous] = await Promise.all([
      readAnalytics(projectId, { startDate: window.start, endDate: window.end }),
      readAnalytics(projectId, { startDate: window.previousStart, endDate: window.previousEnd }).catch(() => null),
    ]);
  } catch (error) {
    // A refusal is a state of the connection, not a bad moment at the other end: no reload
    // advice, and nothing drawn in its place.
    const refused = error instanceof CrawlSeoHttpError && error.refused;
    return (
      <>
        <header className="head analytics-head"><h1>Analytics</h1></header>
        <section className="analytics-missing">
          <h2>{refused ? "Search measurements are not connected for this site yet" : "Measurements could not be read"}</h2>
          <p>
            {refused
              ? "CrawlSEO holds this site's project but nothing is measuring it, so there is no search or site history to read. Nothing has been replaced with a zero or an estimate."
              : "CrawlSEO did not answer just now. Nothing has been replaced with a zero or an estimate. Reload to try again."}
          </p>
        </section>
      </>
    );
  }

  const dates = daysBetween(window.start, window.end);
  const gscRows = current.gsc.pages.length ? current.gsc.pages : current.gsc.queries;
  const search = totalsOf(current.gsc);
  const searchBefore = previous ? totalsOf(previous.gsc) : { clicks: 0, impressions: 0, position: null };
  const searchDaily = current.gsc.daily?.length ? dailyFromSeries(current.gsc.daily, dates) : dailySearch(gscRows, dates);
  const queries = groupQueries(current.gsc.queries);
  const pages = groupPages(current.gsc.pages);
  const devices = current.gsc.devices?.length
    ? current.gsc.devices.map((row) => ({ label: row.device.replace(/^\(not set\)$/i, "Not set") || "Not set", value: row.clicks }))
    : groupDimension(current.gsc.queries, "device");
  const countries = current.gsc.countries?.length
    ? current.gsc.countries.map((row) => ({ label: row.country.replace(/^\(not set\)$/i, "Not set") || "Not set", value: row.clicks }))
    : groupDimension(current.gsc.queries, "country");
  const queryTerms = current.gsc.terms?.queries;
  const pageTerms = current.gsc.terms?.pages;

  const gaDaily = current.ga4.history?.daily ?? [];
  const gaBeforeDaily = previous?.ga4.history?.daily ?? [];
  // The saved Analytics history ends on its own day; a window that runs past it would draw
  // unmeasured days as zero. Read the measured window instead and say where it ends.
  const gaCoverageEnd = current.ga4.history?.coverage.endDate;
  const gaEnd = gaCoverageEnd && gaCoverageEnd < window.end ? gaCoverageEnd : window.end;
  const gaEndDate = new Date(`${gaEnd}T00:00:00Z`);
  const gaStartDate = new Date(gaEndDate);
  gaStartDate.setUTCDate(gaStartDate.getUTCDate() - (days - 1));
  const gaDates = daysBetween(isoDay(gaStartDate), gaEnd);
  const ga = dailySite(gaDaily, gaDates);
  const gaBefore = dailySite(gaBeforeDaily, daysBetween(window.previousStart, window.previousEnd));
  const gaHasHistory = gaDaily.length > 0;
  const weekly = current.ga4.data?.current_week ?? {};
  const gaTotals = gaHasHistory
    ? { sessions: ga.sessions.reduce((a, b) => a + b, 0), views: ga.views.reduce((a, b) => a + b, 0), users: ga.users.reduce((a, b) => a + b, 0) }
    : { sessions: weekly.sessions ?? 0, views: weekly.screenPageViews ?? 0, users: weekly.activeUsers ?? 0 };
  const gaBeforeTotals = gaHasHistory
    ? { sessions: gaBefore.sessions.reduce((a, b) => a + b, 0), views: gaBefore.views.reduce((a, b) => a + b, 0), users: gaBefore.users.reduce((a, b) => a + b, 0) }
    : { sessions: 0, views: 0, users: 0 };
  const gaDelta = (key: "sessions" | "screenPageViews" | "activeUsers", currentValue: number, previousValue: number) =>
    gaHasHistory ? pctChange(currentValue, previousValue) : (current.ga4.data?.delta_pct?.[key] ?? null);
  const history = current.ga4.history;
  const channels = (history?.channels ?? []).map((row) => ({ label: row.channel, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const gaDevices = (history?.devices ?? []).map((row) => ({ label: row.device, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const gaCountries = (history?.countries ?? []).map((row) => ({ label: row.country, value: row.sessions, detail: `${formatNumber(row.users)} users` }));
  const events = (history?.events ?? []).map((row) => ({ label: row.event, value: row.count }));
  const gaPages = (history?.pages ?? []).map((row) => ({ label: prettyPath(row.path), value: row.views, detail: `${formatNumber(row.sessions)} sessions` }));

  const gscHasRows = current.gsc.status === "available" && gscRows.length > 0;
  const gscTrend: TrendSeries[] = [
    { name: "Clicks", values: gscHasRows ? searchDaily.clicks : [], tone: "primary" },
  ];
  const impressionTrend: TrendSeries[] = [
    { name: "Impressions", values: gscHasRows ? searchDaily.impressions : [], tone: "secondary" },
  ];
  const sessionTrend: TrendSeries[] = [
    { name: "Sessions", values: gaHasHistory ? ga.sessions : [], tone: "primary" },
  ];
  const viewTrend: TrendSeries[] = [
    { name: "Page views", values: gaHasHistory ? ga.views : [], tone: "secondary" },
  ];

  const gscConnected = current.gsc.connection.status === "connected" || current.gsc.status === "available";
  const gaConnected = current.ga4.connection.status === "connected" || current.ga4.status === "available";
  const gscNote = connectionNote(current.gsc, "Search Console");
  const gaNote = connectionNote(current.ga4, "Google Analytics");
  const observed = current.gsc.observedAt ?? current.ga4.observedAt;

  return (
    <div className="analytics">
      <header className="analytics-top">
        <div>
          <p className="analytics-eyebrow">Search &amp; site performance</p>
          <h1>{domain ?? "Analytics"}</h1>
          <p className="analytics-sub">
            {formatDay(window.start)} → {formatDay(window.end)}
            {observed ? <> · measured {formatDay(observed)}</> : null}
          </p>
        </div>
        <div className="analytics-controls">
          <span className="analytics-range" role="group" aria-label="Reporting window">
            {RANGES.map((range) => (
              <Link key={range.days} href={`${base}/analytics?days=${range.days}`} aria-current={range.days === days ? "page" : undefined}>
                {range.label}
              </Link>
            ))}
          </span>
          <Link className="analytics-seo-link" href={`${base}/updates`}>Market research ↗</Link>
          <Link className="analytics-seo-link" href={`${base}/seo`}>Recommendations ↗</Link>
        </div>
      </header>

      <section className="kpi-row" aria-label="Headline measurements">
        <Kpi label="Clicks" value={formatNumber(search.clicks)} delta={pctChange(search.clicks, searchBefore.clicks)} note="Google Search" href="#queries" />
        <Kpi label="Impressions" value={formatNumber(search.impressions)} delta={pctChange(search.impressions, searchBefore.impressions)} note="Google Search" href="#queries" />
        <Kpi label="CTR" value={formatPct(search.impressions ? search.clicks / search.impressions : null)} delta={pctChange(search.impressions ? search.clicks / search.impressions : 0, searchBefore.impressions ? searchBefore.clicks / searchBefore.impressions : 0)} note="Google Search" href="#queries" />
        <Kpi label="Average position" value={search.position === null ? "—" : search.position.toFixed(1)} delta={search.position !== null && searchBefore.position !== null ? pctChange(search.position, searchBefore.position) : null} inverse note="Lower is better" href="#queries" />
        <Kpi label="Sessions" value={formatNumber(gaTotals.sessions)} delta={gaDelta("sessions", gaTotals.sessions, gaBeforeTotals.sessions)} note="On-site" href="#onsite" />
        <Kpi label="Users" value={formatNumber(gaTotals.users)} delta={gaDelta("activeUsers", gaTotals.users, gaBeforeTotals.users)} note="On-site" href="#onsite" />
        <Kpi label="Page views" value={formatNumber(gaTotals.views)} delta={gaDelta("screenPageViews", gaTotals.views, gaBeforeTotals.views)} note="On-site" href="#onsite" />
      </section>

      {!gscConnected && gscNote ? <p className="analytics-warning">{gscNote} Search totals and query rows stay empty until it is connected.</p> : null}
      {!gaConnected && gaNote ? <p className="analytics-warning">{gaNote} On-site sessions and page views stay empty until it is connected.</p> : null}

      <section id="search-performance" className="analytics-panel analytics-performance">
        <header className="panel-head">
          <div>
            <p className="panel-eyebrow">Google Search Console</p>
            <h2>Search performance</h2>
          </div>
          <div className="panel-side">
            <p className="panel-meta">
              {queryTerms && pageTerms
                ? `${formatNumber(queryTerms.total)} queries · ${formatNumber(pageTerms.total)} pages`
                : `${gscRows.length.toLocaleString("en-GB")} rows`}
            </p>
            <Link className="panel-go" href={`${base}/seo`}>What to change ↗</Link>
          </div>
        </header>
        <div className="chart-grid">
          <div className="chart-cell">
            <div className="chart-head"><h3>Clicks</h3><b>{formatNumber(search.clicks)}</b></div>
            <TrendChart labels={dates} series={gscTrend} height={210} />
          </div>
          <div className="chart-cell">
            <div className="chart-head"><h3>Impressions</h3><b>{formatNumber(search.impressions)}</b></div>
            <TrendChart labels={dates} series={impressionTrend} height={210} />
          </div>
        </div>
      </section>

      <div className="analytics-split">
        <section id="queries" className="analytics-panel">
          <header className="panel-head">
            <div><p className="panel-eyebrow">What people searched</p><h2>Queries</h2></div>
            <div className="panel-side">
              <p className="panel-meta">
                {queryTerms
                  ? (queryTerms.shown < queryTerms.total
                    ? `top ${formatNumber(queryTerms.shown)} of ${formatNumber(queryTerms.total)}`
                    : `${formatNumber(queryTerms.total)} terms`)
                  : `${queries.length.toLocaleString("en-GB")} terms`}
              </p>
              <Link className="panel-go" href={`${base}/seo`}>Open recommendations ↗</Link>
            </div>
          </header>
          {queries.length ? (
            <div className="table-wrap">
              <table className="analytics-table">
                <thead><tr><th scope="col">Query</th><th scope="col" className="num">Clicks</th><th scope="col" className="num">Impr.</th><th scope="col" className="num">CTR</th><th scope="col" className="num">Pos.</th></tr></thead>
                <tbody>
                  {queries.slice(0, 12).map((row) => (
                    <tr key={row.label}>
                      <th scope="row">{row.label}</th>
                      <td className="num">{formatNumber(row.clicks)}</td>
                      <td className="num">{formatNumber(row.impressions)}</td>
                      <td className="num">{row.impressions ? formatPct(row.clicks / row.impressions) : "—"}</td>
                      <td className="num">{row.position === null ? "—" : row.position.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="chart-note">No query rows were recorded in this window.</p>}
        </section>

        <section id="pages" className="analytics-panel">
          <header className="panel-head">
            <div><p className="panel-eyebrow">Where search landed</p><h2>Pages</h2></div>
            <div className="panel-side">
              <p className="panel-meta">
                {pageTerms
                  ? (pageTerms.shown < pageTerms.total
                    ? `top ${formatNumber(pageTerms.shown)} of ${formatNumber(pageTerms.total)}`
                    : `${formatNumber(pageTerms.total)} pages`)
                  : `${pages.length.toLocaleString("en-GB")} pages`}
              </p>
              <Link className="panel-go" href={`${base}/website`}>Edit the site ↗</Link>
            </div>
          </header>
          {pages.length ? (
            <div className="table-wrap">
              <table className="analytics-table">
                <thead><tr><th scope="col">Page</th><th scope="col" className="num">Clicks</th><th scope="col" className="num">Impr.</th><th scope="col" className="num">Pos.</th></tr></thead>
                <tbody>
                  {pages.slice(0, 12).map((row) => (
                    <tr key={row.label}>
                      <th scope="row"><span className="page-path">{prettyPath(row.label)}</span></th>
                      <td className="num">{formatNumber(row.clicks)}</td>
                      <td className="num">{formatNumber(row.impressions)}</td>
                      <td className="num">{row.position === null ? "—" : row.position.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="chart-note">No page rows were recorded in this window.</p>}
        </section>
      </div>

      <section id="onsite" className="analytics-panel analytics-performance">
        <header className="panel-head">
          <div><p className="panel-eyebrow">Google Analytics</p><h2>On-site behaviour</h2></div>
          <div className="panel-side">
            <p className="panel-meta">{formatDay(gaDates[0])} → {formatDay(gaDates[gaDates.length - 1])}{current.ga4.propertyId ? ` · ${current.ga4.propertyId}` : ""}</p>
            <Link className="panel-go" href={`${base}/website`}>Edit the site ↗</Link>
          </div>
        </header>
        <div className="chart-grid">
          <div className="chart-cell">
            <div className="chart-head"><h3>Sessions</h3><b>{formatNumber(gaTotals.sessions)}</b></div>
            <TrendChart labels={gaDates} series={sessionTrend} height={210} />
          </div>
          <div className="chart-cell">
            <div className="chart-head"><h3>Page views</h3><b>{formatNumber(gaTotals.views)}</b></div>
            <TrendChart labels={gaDates} series={viewTrend} height={210} />
          </div>
        </div>
      </section>

      <div className="analytics-triptych">
        <section className="analytics-panel">
          <header className="panel-head"><div><p className="panel-eyebrow">Last 90 captured days</p><h2>Channels</h2></div></header>
          <BarList rows={channels.slice(0, 7)} />
        </section>
        <section className="analytics-panel">
          <header className="panel-head"><div><p className="panel-eyebrow">Search Console</p><h2>Devices</h2></div></header>
          <BarList rows={devices.slice(0, 5)} />
          <p className="chart-note">Clicks on the queries Google names; Google withholds some, so this is a subset of the site total.</p>
        </section>
        <section className="analytics-panel">
          <header className="panel-head"><div><p className="panel-eyebrow">Search Console</p><h2>Countries</h2></div></header>
          <BarList rows={countries.slice(0, 5)} />
          <p className="chart-note">Clicks on the queries Google names; Google withholds some, so this is a subset of the site total.</p>
        </section>
      </div>

      <div className="analytics-split">
        <section className="analytics-panel">
          <header className="panel-head"><div><p className="panel-eyebrow">Google Analytics · last 90 captured days</p><h2>Top pages</h2></div></header>
          <BarList rows={gaPages.slice(0, 8)} />
        </section>
        <section className="analytics-panel">
          <header className="panel-head"><div><p className="panel-eyebrow">Google Analytics · last 90 captured days</p><h2>Events</h2></div></header>
          <BarList rows={events.slice(0, 8)} />
        </section>
      </div>

      <footer className="analytics-foot">
        <p>
          Search totals are summed over every row in the window; the query and page tables are rankings of the top{" "}
          {formatNumber(Math.max(queryTerms?.shown ?? 0, pageTerms?.shown ?? 0) || gscRows.length)} and say how many there are.
          Nothing is estimated or filled in.
          {current.ga4.latestSync.observedAt ? ` Analytics synced ${formatDay(current.ga4.latestSync.observedAt)}.` : ""}
          {current.gsc.latestSync.observedAt ? ` Search synced ${formatDay(current.gsc.latestSync.observedAt)}.` : ""}
        </p>
        <p>{current.gsc.coverage ? `Search coverage ${formatDay(current.gsc.coverage.startDate)} → ${formatDay(current.gsc.coverage.endDate)}.` : "Search coverage is not reported."} {current.ga4.coverage ? `Analytics coverage ${formatDay(current.ga4.coverage.startDate)} → ${formatDay(current.ga4.coverage.endDate)}.` : "Analytics coverage is not reported."}</p>
      </footer>
    </div>
  );
}
