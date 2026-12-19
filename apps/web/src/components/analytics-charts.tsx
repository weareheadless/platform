/**
 * Server-drawn charts with one live layer.
 *
 * The geometry is still the data: an SVG whose path is the measured series, drawn once so the
 * page paints without a charting bundle. The only client work is the probe — pointing at a day
 * reads that day's numbers out of the same arrays, so the pointer can never invent a value the
 * server did not send. Two series share one scale so a reader can compare them honestly; a series
 * with no value is left out rather than drawn as zero.
 */
"use client";

import { useId, useRef, useState } from "react";

type Point = { x: number; y: number };

function scale(values: number[], width: number, height: number, pad: { top: number; right: number; bottom: number; left: number }) {
  const max = Math.max(...values, 1);
  const min = 0;
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const x = (index: number, count: number) => pad.left + (count <= 1 ? innerW / 2 : (index / (count - 1)) * innerW);
  const y = (value: number) => pad.top + innerH - ((value - min) / (max - min || 1)) * innerH;
  return { x, y, max, innerW, innerH };
}

/** Catmull-Rom to cubic Bézier: a calm curve that still passes through every measured day. */
function smooth(points: Point[]): string {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  let path = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[index - 1] ?? points[index]!;
    const p1 = points[index]!;
    const p2 = points[index + 1]!;
    const p3 = points[index + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    path += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return path;
}

function shortDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

export type TrendSeries = { name: string; values: (number | null)[]; tone: "primary" | "secondary" };

/**
 * Which measured day a pointer is over, from the pointer's x and the plot's box.
 *
 * Kept out of the component so the mapping — the one thing a hover can get wrong — is testable
 * without a browser: outside the plot clamps to the first or last day, never to a day that was
 * not measured.
 */
export function nearestIndex(
  clientX: number,
  rect: { left: number; width: number },
  view: { width: number; padLeft: number; padRight: number; count: number },
): number | null {
  if (view.count < 2 || !rect.width) return null;
  const inView = ((clientX - rect.left) / rect.width) * view.width;
  const ratio = (inView - view.padLeft) / (view.width - view.padLeft - view.padRight);
  return Math.min(view.count - 1, Math.max(0, Math.round(ratio * (view.count - 1))));
}

export function TrendChart({
  labels,
  series,
  height = 232,
  unit,
}: {
  labels: string[];
  series: TrendSeries[];
  height?: number;
  unit?: string;
}) {
  const width = 760;
  const pad = { top: 18, right: 14, bottom: 30, left: 46 };
  const fillId = `trend-fill-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const plot = useRef<HTMLDivElement>(null);
  const [probe, setProbe] = useState<number | null>(null);
  const present = series.filter((entry) => entry.values.some((value) => value !== null));
  if (!present.length || !labels.length) {
    return (
      <div className="chart-empty" style={{ minHeight: height }}>
        <p>No measured days in this window yet.</p>
        <span>Measurements appear after the next Google sync.</span>
      </div>
    );
  }
  const all = present.flatMap((entry) => entry.values.filter((value): value is number => value !== null));
  const { x, y, max } = scale(all, width, height, pad);
  const ticks = [0, max / 2, max];
  const every = Math.max(1, Math.ceil(labels.length / 6));
  const tickIndices = new Set<number>();
  for (let index = 0; index < labels.length; index += every) tickIndices.add(index);
  const lastIndex = labels.length - 1;
  const lastTick = Math.max(...tickIndices);
  if (lastIndex - lastTick >= every) tickIndices.add(lastIndex);

  const indexAt = (clientX: number): number | null => {
    const element = plot.current;
    if (!element) return null;
    return nearestIndex(clientX, element.getBoundingClientRect(), {
      width, padLeft: pad.left, padRight: pad.right, count: labels.length,
    });
  };

  const readout = probe !== null
    ? present.map((entry) => ({ name: entry.name, tone: entry.tone, value: entry.values[probe] })).filter((row) => row.value !== null && row.value !== undefined)
    : [];

  return (
    <figure className="trend">
      <div
        ref={plot}
        className="trend-plot"
        data-probing={probe !== null ? "true" : undefined}
        onPointerMove={(event) => setProbe(indexAt(event.clientX))}
        onPointerDown={(event) => setProbe(indexAt(event.clientX))}
        onPointerLeave={() => setProbe(null)}
      >
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${present.map((entry) => entry.name).join(" and ")} over ${labels.length} days`}>
          <defs>
            <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-primary)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--chart-primary)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className="trend-grid" />
              <text x={pad.left - 10} y={y(tick) + 4} textAnchor="end" className="trend-axis">{compact(tick)}</text>
            </g>
          ))}
          {probe !== null ? (
            <line x1={x(probe, labels.length)} x2={x(probe, labels.length)} y1={pad.top} y2={height - pad.bottom} className="trend-rule" />
          ) : null}
          {present.map((entry) => {
            const points = entry.values
              .map((value, index) => (value === null ? null : { x: x(index, labels.length), y: y(value), value, index }))
              .filter((point): point is Point & { value: number; index: number } => point !== null);
            const line = smooth(points);
            const area = points.length ? `${line} L ${points[points.length - 1]!.x} ${height - pad.bottom} L ${points[0]!.x} ${height - pad.bottom} Z` : "";
            return (
              <g key={entry.name} className={`trend-series trend-series-${entry.tone}`}>
                {entry.tone === "primary" && area ? <path d={area} fill={`url(#${fillId})`} className="trend-area" /> : null}
                <path d={line} pathLength={1} className="trend-line" />
                {points.map((point) => (
                  <circle
                    key={point.index}
                    cx={point.x}
                    cy={point.y}
                    r={probe === point.index ? 4 : 2.4}
                    className="trend-dot"
                    data-probed={probe === point.index ? "true" : undefined}
                  >
                    <title>{`${shortDate(labels[point.index]!)} · ${entry.name} ${point.value.toLocaleString("en-GB")}${unit ? ` ${unit}` : ""}`}</title>
                  </circle>
                ))}
              </g>
            );
          })}
          {labels.map((label, index) =>
            tickIndices.has(index) ? (
              <text key={label} x={x(index, labels.length)} y={height - 8} textAnchor={index === 0 ? "start" : index === labels.length - 1 ? "end" : "middle"} className="trend-axis">
                {shortDate(label)}
              </text>
            ) : null,
          )}
        </svg>
        {probe !== null && readout.length ? (
          <div
            className="trend-probe"
            data-flip={probe > labels.length * 0.62 ? "true" : undefined}
            style={{ left: `${(x(probe, labels.length) / width) * 100}%` }}
          >
            <span className="trend-probe-day">{shortDate(labels[probe]!)}</span>
            {readout.map((row) => (
              <span key={row.name} className={`trend-probe-row trend-key-${row.tone}`}>
                {row.name}
                <b>{Math.round(row.value as number).toLocaleString("en-GB")}</b>
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <figcaption>
        {present.map((entry) => (
          <span key={entry.name} className={`trend-key trend-key-${entry.tone}`}>{entry.name}</span>
        ))}
        <span className="trend-hint">Point at a day</span>
      </figcaption>
    </figure>
  );
}

export function Sparkline({ values, tone = "primary" }: { values: number[]; tone?: "primary" | "secondary" }) {
  if (!values.length) return null;
  const width = 180;
  const height = 48;
  const max = Math.max(...values, 1);
  const points = values.map((value, index) => ({
    x: (index / Math.max(1, values.length - 1)) * width,
    y: height - 4 - (value / max) * (height - 8),
  }));
  const line = smooth(points);
  const area = `${line} L ${width} ${height} L 0 ${height} Z`;
  return (
    <svg className={`spark spark-${tone}`} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={area} className="spark-area" />
      <path d={line} className="spark-line" />
    </svg>
  );
}

export function BarList({ rows, unit }: { rows: { label: string; value: number; detail?: string }[]; unit?: string }) {
  if (!rows.length) return <p className="chart-note">No rows in this window.</p>;
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <ul className="bar-list">
      {rows.map((row) => (
        <li key={row.label}>
          <span className="bar-label">{row.label}</span>
          <span className="bar-track"><i style={{ width: `${Math.max(2, (row.value / max) * 100)}%` }} /></span>
          <b>{row.value.toLocaleString("en-GB")}{unit ? <small>{unit}</small> : null}</b>
          {row.detail ? <small className="bar-detail">{row.detail}</small> : null}
        </li>
      ))}
    </ul>
  );
}
