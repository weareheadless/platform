"use client";

/**
 * Analytics: the full dashboard, with coverage beside every comparison.
 *
 * Totals are sums of the recorded days in the window. A change against the previous window is
 * shown only when both windows are fully covered; otherwise the card says how many days exist and
 * why no growth claim is made. Charts leave unrecorded days as gaps, never zero. Drill-downs open
 * a query or the coverage detail and return to the same range.
 *
 * Routes: `analytics?days=7|28|90`, `analytics/query/<id>`, `analytics/coverage`.
 */
import { useId, useMemo, useRef, useState, type PointerEvent } from "react";

import {
  Back,
  connection,
  Eyebrow,
  formatNumber,
  Go,
  Missing,
  Provenance,
  shortDay,
  sitePage,
  StateBadge,
  withFrom,
  type BarRow,
  type Metric,
  type QueryRow,
  type RangeKey,
  type SpaceProps,
  type SpacesData,
} from "./SpacesShared";

const RANGES: RangeKey[] = ["7", "28", "90"];

function rangeOf(query: URLSearchParams): RangeKey {
  const days = query.get("days");
  return days === "7" || days === "90" ? days : "28";
}

type Window = { start: number; end: number; days: number };

function windows(data: SpacesData, range: RangeKey): { current: Window; previous: Window | null } {
  const days = Number(range);
  const end = data.analytics.dates.length;
  const start = Math.max(0, end - days);
  const prevStart = start - days;
  return { current: { start, end, days }, previous: prevStart >= 0 ? { start: prevStart, end: start, days } : null };
}

type Measure = { total: number | null; covered: number; days: number };

function measure(series: (number | null)[], window: Window): Measure {
  let total = 0;
  let covered = 0;
  for (let index = window.start; index < window.end; index += 1) {
    const value = series[index];
    if (typeof value === "number") {
      total += value;
      covered += 1;
    }
  }
  return { total: covered ? total : null, covered, days: window.days };
}

/**
 * A change is a fact only when both windows are complete, the base is not zero and the totals are
 * recorded rather than drawn from illustrative daily values.
 */
function change(current: Measure, previous: Measure | null, exact: boolean): { value: number | null; reason: string | null } {
  if (current.covered < current.days) return { value: null, reason: `Only ${current.covered} of ${current.days} days recorded. No comparison made.` };
  if (!previous) return { value: null, reason: "No comparison period is recorded." };
  if (previous.covered < previous.days) return { value: null, reason: `Comparison period has ${previous.covered} of ${previous.days} days recorded. No comparison made.` };
  if (!exact) return { value: null, reason: "No recorded comparison for this window. Daily values are illustrative." };
  if (!previous.total) return { value: null, reason: "The comparison period has no activity to compare with." };
  return { value: ((current.total ?? 0) - previous.total) / previous.total, reason: null };
}

/** Whether a total (or a change) for this metric and window is a recorded figure. */
function recorded(data: SpacesData, range: RangeKey, metric: Metric, kind: "totals" | "comparisons") {
  const illustrative = data.analytics.illustrative;
  return !illustrative || Boolean(illustrative[kind][range]?.includes(metric));
}

function windowLabel(data: SpacesData, window: Window) {
  const first = data.analytics.dates[window.start];
  const last = data.analytics.dates[window.end - 1];
  return first && last ? `${shortDay(first)} – ${shortDay(last)}` : "Unknown dates";
}

export function SpacesAnalytics(props: SpaceProps) {
  const [, section, id] = props.path;
  if (section === "query") return <QueryDetail {...props} id={id ?? ""} />;
  if (section === "coverage") return <CoverageDetail {...props} />;
  return <Dashboard {...props} />;
}

function Kpi({ label, value, measured, delta, source, target, compared, illustrative }: { label: string; value: string; measured: Measure; delta: ReturnType<typeof change>; source: string; target: string; compared: string | null; illustrative: boolean }) {
  const tone = delta.value === null ? "muted" : delta.value >= 0 ? "ok" : "bad";
  return (
    <button type="button" className="ws-kpi" onClick={() => document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
      <span className="ws-eyebrow">{label}</span>
      <b>{value}</b>
      {delta.value !== null ? (
        <span className="ws-delta" data-tone={tone}>
          {delta.value >= 0 ? "▲" : "▼"} {Math.abs(delta.value * 100).toFixed(1)}% vs {compared ?? "the comparison period"}
        </span>
      ) : (
        <span className="ws-delta" data-tone="muted">
          {delta.reason}
        </span>
      )}
      <small>
        {source} · {measured.covered} of {measured.days} days recorded
      </small>
      {illustrative ? (
        <span className="ws-pill" data-tone="warn">
          Illustrative total
        </span>
      ) : null}
    </button>
  );
}

/** One daily series over a window; exported for the live Analytics page, which passes `illustrative: null`. */
export function Chart({ title, dates, values, unit, illustrative }: { title: string; dates: string[]; values: (number | null)[]; unit: string; illustrative: string | null }) {
  const width = 640;
  const height = 200;
  const pad = { top: 14, right: 12, bottom: 26, left: 40 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const numbers = values.filter((value): value is number => typeof value === "number");
  const max = Math.max(1, ...numbers);
  const x = (index: number) => pad.left + (values.length <= 1 ? innerW / 2 : (index / (values.length - 1)) * innerW);
  const y = (value: number) => pad.top + innerH - (value / max) * innerH;
  const [probe, setProbe] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const gradient = useId();

  /** Runs of recorded days; an unrecorded day ends a run, so the line has a gap, not a zero. */
  const segments = useMemo(() => {
    const out: { x: number; y: number }[][] = [];
    let run: { x: number; y: number }[] = [];
    values.forEach((value, index) => {
      if (typeof value !== "number") {
        if (run.length) out.push(run);
        run = [];
        return;
      }
      run.push({ x: x(index), y: y(value) });
    });
    if (run.length) out.push(run);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- x/y derive from values
  }, [values, max]);

  const missing = values.length - numbers.length;
  const gaps: [number, number][] = [];
  values.forEach((value, index) => {
    if (typeof value === "number") return;
    const last = gaps[gaps.length - 1];
    if (last && last[1] === index - 1) last[1] = index;
    else gaps.push([index, index]);
  });
  const total = numbers.reduce((sum, value) => sum + value, 0);
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || values.length < 1) return;
    const px = ((event.clientX - box.left) / box.width) * width;
    const index = Math.round(((px - pad.left) / innerW) * (values.length - 1));
    setProbe(Math.min(values.length - 1, Math.max(0, index)));
  };
  const probeValue = probe === null ? undefined : values[probe];
  const probeDay = probe === null ? undefined : dates[probe];

  return (
    <figure className="ws-chart">
      <figcaption>
        <span>
          {title}
          {illustrative ? (
            <span className="ws-pill" data-tone="warn" title={illustrative}>
              Illustrative daily values
            </span>
          ) : null}
        </span>
        <b>{numbers.length ? formatNumber(total) : "No data"}</b>
      </figcaption>
      <svg
        ref={ref}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${illustrative ? "Illustrative. " : ""}${title}: ${numbers.length ? `${formatNumber(total)} ${unit}` : "no recorded days"} over ${values.length} days${missing ? `, ${missing} days not recorded` : ""}.`}
        onPointerMove={onMove}
        onPointerLeave={() => setProbe(null)}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--accent, #6ee7f2)" stopOpacity=".28" />
            <stop offset="1" stopColor="var(--accent, #6ee7f2)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((tick) => (
          <g key={tick}>
            <line x1={pad.left} x2={width - pad.right} y1={pad.top + innerH * (1 - tick)} y2={pad.top + innerH * (1 - tick)} className="ws-grid" />
            <text x={pad.left - 8} y={pad.top + innerH * (1 - tick) + 4} textAnchor="end" className="ws-axis">
              {Math.round(max * tick).toLocaleString("en-US")}
            </text>
          </g>
        ))}
        {gaps.map(([from, to]) => {
          const step = values.length > 1 ? innerW / (values.length - 1) : innerW;
          const left = Math.max(pad.left, x(from) - step / 2);
          const right = Math.min(width - pad.right, x(to) + step / 2);
          return <rect key={from} x={left} y={pad.top} width={Math.max(1, right - left)} height={innerH} className="ws-gap" />;
        })}
        {segments.map((run) => {
          const line = run.map((point, index) => `${index ? "L" : "M"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
          const first = run[0]!;
          const last = run[run.length - 1]!;
          const base = (pad.top + innerH).toFixed(1);
          return (
            <g key={`${first.x}-${last.x}`}>
              <path d={`${line} L ${last.x.toFixed(1)} ${base} L ${first.x.toFixed(1)} ${base} Z`} fill={`url(#${gradient})`} />
              {run.length > 1 ? <path d={line} className="ws-line" /> : <circle cx={first.x} cy={first.y} r={2.5} className="ws-dot" />}
            </g>
          );
        })}
        {dates.length ? (
          <>
            <text x={pad.left} y={height - 6} className="ws-axis">
              {shortDay(dates[0] ?? "")}
            </text>
            <text x={width - pad.right} y={height - 6} textAnchor="end" className="ws-axis">
              {shortDay(dates.at(-1) ?? "")}
            </text>
          </>
        ) : null}
        {probe !== null ? (
          <g>
            <line x1={x(probe)} x2={x(probe)} y1={pad.top} y2={pad.top + innerH} className="ws-probe" />
            {typeof probeValue === "number" ? <circle cx={x(probe)} cy={y(probeValue)} r={4} className="ws-dot" /> : null}
          </g>
        ) : null}
      </svg>
      <p className="ws-chart-probe" aria-live="polite">
        {probeDay ? `${shortDay(probeDay)} · ${typeof probeValue === "number" ? `${formatNumber(probeValue)} ${unit}` : "Not recorded"}` : !numbers.length ? "No measured days in this window yet." : missing ? `Shaded days were not recorded (${missing}).` : "Point at a day to read it."}
      </p>
    </figure>
  );
}

function Bars({ title, eyebrow, rows }: { title: string; eyebrow: string; rows: BarRow[] | null }) {
  const max = Math.max(1, ...(rows ?? []).map((row) => row.value));
  return (
    <div className="ws-card ws-tight">
      <p className="ws-eyebrow">{eyebrow}</p>
      <h3 className="ws-h3">{title}</h3>
      {rows && rows.length ? (
        <ul className="ws-bars">
          {rows.map((row) => (
            <li key={row.label}>
              <span>{row.label}</span>
              <span className="ws-bar-track" aria-hidden="true">
                <span style={{ width: `${(row.value / max) * 100}%` }} />
              </span>
              <b>{formatNumber(row.value)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ws-empty">Not recorded for this window.</p>
      )}
    </div>
  );
}

type SortKey = "clicks" | "impressions" | "ctr" | "position";

function QueryTable({ rows, go, range, page }: { rows: QueryRow[]; go: (page: string) => void; range: RangeKey; page: string }) {
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SortKey>("clicks");
  const needle = filter.trim().toLowerCase();
  const ctr = (row: QueryRow) => (row.impressions ? row.clicks / row.impressions : 0);
  const sorted = rows
    .filter((row) => !needle || row.query.toLowerCase().includes(needle))
    .sort((a, b) => {
      if (sort === "position") return (a.position ?? Infinity) - (b.position ?? Infinity);
      if (sort === "ctr") return ctr(b) - ctr(a);
      return b[sort] - a[sort];
    });
  const header = (key: SortKey, label: string) => (
    <th scope="col" aria-sort={sort === key ? (key === "position" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => setSort(key)}>
        {label}
      </button>
    </th>
  );
  return (
    <div className="ws-card">
      <div className="ws-bar">
        <div>
          <p className="ws-eyebrow">What people searched</p>
          <h3 className="ws-h3">Queries</h3>
        </div>
        <label className="ws-search">
          <span className="ws-sr">Filter queries</span>
          <input type="search" value={filter} placeholder="Filter queries" onChange={(event) => setFilter(event.target.value)} />
        </label>
      </div>
      <div className="ws-table">
        <table>
          <thead>
            <tr>
              <th scope="col">Query</th>
              {header("clicks", "Clicks")}
              {header("impressions", "Impressions")}
              {header("ctr", "CTR")}
              {header("position", "Position")}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <Go to={withFrom(`analytics/query/${row.id}?days=${range}`, page)} go={go}>
                    {row.query}
                  </Go>
                </th>
                <td>{formatNumber(row.clicks)}</td>
                <td>{formatNumber(row.impressions)}</td>
                <td>{(ctr(row) * 100).toFixed(1)}%</td>
                <td>{row.position === null ? "—" : row.position.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!sorted.length ? <p className="ws-empty">No query matches “{filter}”.</p> : null}
      </div>
      <p className="ws-muted ws-small">
        {sorted.length} of {rows.length} queries recorded for this window.
      </p>
    </div>
  );
}

function Dashboard({ data, go, query, page }: SpaceProps) {
  const range = rangeOf(query);
  const { current, previous } = windows(data, range);
  const analytics = data.analytics;
  const search = connection(data, analytics.search.connectionId);
  const site = connection(data, analytics.site.connectionId);
  const leads = connection(data, analytics.outcomes.leadsConnectionId);

  const clicks = measure(analytics.search.clicks, current);
  const impressions = measure(analytics.search.impressions, current);
  const sessions = measure(analytics.site.sessions, current);
  const views = measure(analytics.site.views, current);
  const prev = (series: (number | null)[]) => (previous ? measure(series, previous) : null);
  const dates = analytics.dates.slice(current.start, current.end);
  const slice = (series: (number | null)[]) => series.slice(current.start, current.end);
  const exact = (metric: Metric) => recorded(data, range, metric, "comparisons");
  const exactTotal = (metric: Metric) => recorded(data, range, metric, "totals");
  const compared = previous ? windowLabel(data, previous) : null;
  const note = analytics.illustrative?.note ?? null;
  const ctrValue = clicks.total !== null && impressions.total ? clicks.total / impressions.total : null;
  const rows = analytics.queries[range];
  const sameRange = (to: string) => withFrom(to, page);

  const headline = (() => {
    const clickChange = change(clicks, prev(analytics.search.clicks), exact("clicks"));
    if (clickChange.value !== null) {
      const word = clickChange.value < 0 ? "fell" : "rose";
      return `Search clicks ${word}.${sessions.covered < sessions.days ? " Site visits have gaps." : ""}`;
    }
    return sessions.covered < sessions.days ? "Search is recorded. Site visits have gaps." : "Search and site activity.";
  })();

  return (
    <section className="ws-space ws-analytics" aria-labelledby="ws-analytics-title">
      <div className="ws-bar ws-bar-top">
        <div>
          <Eyebrow>
            Analytics · {windowLabel(data, current)} · {data.business.domain}
          </Eyebrow>
          <h1 id="ws-analytics-title" className="ws-title">
            {headline}
          </h1>
        </div>
        <span className="ws-segmented" role="group" aria-label="Reporting window">
          {RANGES.map((key) => (
            <Go key={key} to={key === "28" ? "analytics" : `analytics?days=${key}`} go={go} current={key === range}>
              {key} days
            </Go>
          ))}
        </span>
      </div>

      <Go to={sameRange(`analytics/coverage?days=${range}`)} go={go} className="ws-coverage-strip">
        <span className="ws-strip-row">
          <span className="ws-strip-label">Selected · {windowLabel(data, current)}</span>
          {[
            { source: search, measured: clicks },
            { source: site, measured: sessions },
          ].map(({ source, measured }) =>
            source ? (
              <span key={source.id}>
                <StateBadge state={source.state} /> <b>{source.name}</b> {measured.covered} of {measured.days} days recorded
              </span>
            ) : null,
          )}
        </span>
        <span className="ws-strip-row ws-strip-compare">
          <span className="ws-strip-label">Compared with · {compared ?? "no earlier period"}</span>
          {previous
            ? [
                { source: search, measured: measure(analytics.search.clicks, previous) },
                { source: site, measured: measure(analytics.site.sessions, previous) },
              ].map(({ source, measured }) =>
                source ? (
                  <span key={source.id}>
                    {source.name} {measured.covered} of {measured.days} days recorded
                  </span>
                ) : null,
              )
            : null}
          <span className="ws-strip-link">Coverage details →</span>
        </span>
      </Go>
      {note ? (
        <p className="ws-illustrative">
          <span className="ws-pill" data-tone="warn">
            Illustrative
          </span>{" "}
          {note}
        </p>
      ) : null}

      <div className="ws-kpis" aria-label="Headline measurements">
        <Kpi label="Clicks" value={formatNumber(clicks.total)} measured={clicks} delta={change(clicks, prev(analytics.search.clicks), exact("clicks"))} compared={compared} illustrative={!exactTotal("clicks")} source="Google Search" target="ws-queries" />
        <Kpi label="Impressions" value={formatNumber(impressions.total)} measured={impressions} delta={change(impressions, prev(analytics.search.impressions), exact("impressions"))} compared={compared} illustrative={!exactTotal("impressions")} source="Google Search" target="ws-queries" />
        <Kpi label="CTR" value={ctrValue === null ? "Unknown" : `${(ctrValue * 100).toFixed(2)}%`} measured={clicks} delta={{ value: null, reason: "Rate, not a total." }} compared={compared} illustrative={!exactTotal("clicks") || !exactTotal("impressions")} source="Google Search" target="ws-queries" />
        <Kpi label="Sessions" value={formatNumber(sessions.total)} measured={sessions} delta={change(sessions, prev(analytics.site.sessions), exact("sessions"))} compared={compared} illustrative={!exactTotal("sessions")} source="Google Analytics" target="ws-onsite" />
        <Kpi label="Page views" value={formatNumber(views.total)} measured={views} delta={change(views, prev(analytics.site.views), exact("views"))} compared={compared} illustrative={!exactTotal("views")} source="Google Analytics" target="ws-onsite" />
      </div>

      <div className="ws-alert">
        <h2>Did visits produce inquiries?</h2>
        <p>
          {leads?.state === "available" ? analytics.outcomes.note : `${leads?.name ?? "Website messages"} ${leads ? "are unavailable" : "are not connected"}. Lead volume and attribution are unknown.`}
        </p>
        <div className="ws-actions">
          <Go to={withFrom("leads", page)} go={go} className="ws-ghost">
            Check lead coverage
          </Go>
        </div>
      </div>

      <h2 className="ws-h2" id="ws-search">
        Search performance
      </h2>
      <div className="ws-grid-2">
        <Chart title="Clicks" unit="clicks" illustrative={note} dates={dates} values={slice(analytics.search.clicks)} />
        <Chart title="Impressions" unit="impressions" illustrative={note} dates={dates} values={slice(analytics.search.impressions)} />
      </div>

      <div id="ws-queries">
        {rows ? (
          <QueryTable key={range} rows={rows} go={go} range={range} page={page} />
        ) : (
          <div className="ws-card">
            <h3 className="ws-h3">Queries</h3>
            <p className="ws-empty">No query breakdown is recorded for the {range}-day window.</p>
          </div>
        )}
      </div>

      <div className="ws-grid-2">
        <Bars eyebrow="Google Search" title="Devices" rows={analytics.devices[range]} />
        <Bars eyebrow="Google Search" title="Countries" rows={analytics.countries[range]} />
      </div>

      <h2 className="ws-h2" id="ws-onsite">
        On-site behaviour
      </h2>
      <div className="ws-grid-2">
        <Chart title="Sessions" unit="sessions" illustrative={note} dates={dates} values={slice(analytics.site.sessions)} />
        <Chart title="Page views" unit="views" illustrative={note} dates={dates} values={slice(analytics.site.views)} />
      </div>

      <div className="ws-card">
        <p className="ws-eyebrow">Google Analytics · {analytics.pages?.window ?? "window unknown"}</p>
        <h3 className="ws-h3">Landing pages</h3>
        <p className="ws-muted ws-small">A separate report; it does not follow the range above.</p>
        {analytics.pages && analytics.pages.rows.length ? (
          <ol className="ws-list">
            {analytics.pages.rows.map((row) => {
              const target = sitePage(data, row.pageId);
              const body = (
                <>
                  <span className="ws-row-main">
                    <b>{target?.title ?? row.path}</b>
                    <small>
                      {row.path} · {formatNumber(row.views)} views
                    </small>
                  </span>
                  <span className="ws-num">{formatNumber(row.sessions)}</span>
                </>
              );
              return (
                <li key={row.path}>
                  {target ? (
                    <Go to={withFrom(`website/page/${target.id}`, page)} go={go} className="ws-row">
                      {body}
                    </Go>
                  ) : (
                    <div className="ws-row ws-row-static">{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="ws-empty">No landing-page report is recorded.</p>
        )}
      </div>
      <Provenance data={data} />
    </section>
  );
}

function CoverageDetail({ data, go, query, page }: SpaceProps) {
  const sources = [
    { id: data.analytics.search.connectionId, series: data.analytics.search.clicks, metric: "clicks" as const },
    { id: data.analytics.site.connectionId, series: data.analytics.site.sessions, metric: "sessions" as const },
  ];
  return (
    <section className="ws-space" aria-labelledby="ws-coverage-title">
      <Back query={query} fallback={`analytics?days=${rangeOf(query)}`} go={go} />
      <Eyebrow>Analytics / Coverage</Eyebrow>
      <h1 id="ws-coverage-title" className="ws-title">
        Which days are recorded.
      </h1>
      <p className="ws-lede">A change is shown only when every selected day and every day of the comparison period are recorded. Otherwise the dashboard gives the count of recorded days and makes no growth claim.</p>
      {data.analytics.illustrative ? (
        <p className="ws-illustrative">
          <span className="ws-pill" data-tone="warn">
            Illustrative
          </span>{" "}
          {data.analytics.illustrative.note}
        </p>
      ) : null}
      {sources.map((source) => {
        const record = connection(data, source.id);
        return (
          <div className="ws-card" key={source.id}>
            <div className="ws-bar">
              <h2 className="ws-h3">{record?.name ?? source.id}</h2>
              {record ? <StateBadge state={record.state} /> : null}
            </div>
            <p className="ws-muted">
              {record?.coverage ? `The source reports data for ${record.coverage}.` : "The source reports no coverage."} {record?.lastSync ? `Last sync ${record.lastSync}.` : ""}
            </p>
            <div className="ws-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Selected days</th>
                    <th scope="col">Recorded</th>
                    <th scope="col">Comparison period</th>
                    <th scope="col">Recorded</th>
                    <th scope="col">Change in {source.metric}</th>
                  </tr>
                </thead>
                <tbody>
                  {RANGES.map((range) => {
                    const { current, previous } = windows(data, range);
                    const now = measure(source.series, current);
                    const before = previous ? measure(source.series, previous) : null;
                    const delta = change(now, before, recorded(data, range, source.metric, "comparisons"));
                    return (
                      <tr key={range}>
                        <th scope="row">
                          <Go to={range === "28" ? "analytics" : `analytics?days=${range}`} go={go}>
                            {range} days · {windowLabel(data, current)}
                          </Go>
                        </th>
                        <td>
                          {now.covered}/{now.days}
                        </td>
                        <td>{previous ? windowLabel(data, previous) : "None"}</td>
                        <td>{before ? `${before.covered}/${before.days}` : "—"}</td>
                        <td title={delta.reason ?? undefined}>{delta.value !== null ? `${(delta.value * 100).toFixed(1)}%` : delta.reason ? "Not made" : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Go to={withFrom(`settings/connections/${source.id}`, page)} go={go}>
              Connection details →
            </Go>
          </div>
        );
      })}
      <Provenance data={data} />
    </section>
  );
}

function QueryDetail({ data, go, query, id, page }: SpaceProps & { id: string }) {
  const range = rangeOf(query);
  const row = data.analytics.queries[range]?.find((item) => item.id === id) ?? RANGES.map((key) => data.analytics.queries[key]?.find((item) => item.id === id)).find(Boolean) ?? null;
  if (!row) {
    return (
      <section className="ws-space">
        <Back query={query} fallback={`analytics?days=${range}`} go={go} />
        <Missing title="This query is not recorded for any window" />
      </section>
    );
  }
  const landing = sitePage(data, row.pageId);
  const inRange = Boolean(data.analytics.queries[range]?.some((item) => item.id === id));
  return (
    <section className="ws-space" aria-labelledby="ws-query-title">
      <Back query={query} fallback={`analytics?days=${range}`} go={go} />
      <Eyebrow>Analytics / Query · {inRange ? `${range} days` : "another window"}</Eyebrow>
      <h1 id="ws-query-title" className="ws-title">
        “{row.query}”
      </h1>
      <dl className="ws-facts">
        <div>
          <dt>Clicks</dt>
          <dd>{formatNumber(row.clicks)}</dd>
        </div>
        <div>
          <dt>Impressions</dt>
          <dd>{formatNumber(row.impressions)}</dd>
        </div>
        <div>
          <dt>CTR</dt>
          <dd>{row.impressions ? `${((row.clicks / row.impressions) * 100).toFixed(1)}%` : "Unknown"}</dd>
        </div>
        <div>
          <dt>Average position</dt>
          <dd>{row.position === null ? "Unknown" : row.position.toFixed(1)}</dd>
        </div>
      </dl>
      <div className="ws-card">
        <h2 className="ws-h3">Where it lands</h2>
        {landing ? (
          <Go to={withFrom(`website/page/${landing.id}`, page)} go={go} className="ws-row">
            <span className="ws-row-main">
              <b>{landing.title}</b>
              <small>{landing.path}</small>
            </span>
          </Go>
        ) : (
          <p className="ws-muted">No landing page is recorded for this query.</p>
        )}
      </div>
      {row.links.length ? (
        <div className="ws-links">
          {row.links.map((link) => (
            <Go key={link.page} to={withFrom(link.page, page)} go={go} className="ws-row">
              <span className="ws-row-main">
                <b>{link.label}</b>
              </span>
            </Go>
          ))}
        </div>
      ) : null}
      <p className="ws-muted">Search activity shows interest. It does not show that a page or change caused an inquiry.</p>
      <Provenance data={data} />
    </section>
  );
}
