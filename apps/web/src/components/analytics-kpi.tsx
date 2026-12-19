import Link from "next/link";

/**
 * One headline measurement, and the door to the detail behind it.
 *
 * A number on this page is never a dead end: the card links to the panel that explains it, and
 * the arrow appears when the card is looked at, so the page is navigable without a second row of
 * buttons. The delta says which way it moved, in the reader's words, not only in colour.
 */
export function Kpi({
  label,
  value,
  delta,
  note,
  inverse,
  href,
}: {
  label: string;
  value: string;
  delta?: number | null;
  note?: string;
  inverse?: boolean;
  href?: string;
}) {
  const body = (
    <>
      <span className="kpi-label">{label}</span>
      <b>{value}</b>
      {delta !== undefined ? <Delta value={delta} inverse={inverse} /> : null}
      {note ? <small>{note}</small> : null}
      {href ? <span className="kpi-go" aria-hidden="true">↗</span> : null}
    </>
  );
  if (!href) return <div className="kpi">{body}</div>;
  return <Link className="kpi" href={href}>{body}</Link>;
}

export function Delta({ value, inverse }: { value: number | null; inverse?: boolean }) {
  if (value === null || !Number.isFinite(value)) return <span className="kpi-delta kpi-delta-flat">—</span>;
  const good = inverse ? value < 0 : value > 0;
  const flat = Math.abs(value) < 0.05;
  return (
    <span
      className="kpi-delta"
      data-good={flat ? undefined : good ? "true" : "false"}
      aria-label={`${flat ? "unchanged" : value > 0 ? "up" : "down"} ${Math.abs(value).toFixed(1)} per cent`}
    >
      <span className="kpi-arrow" aria-hidden="true">{flat ? "·" : value > 0 ? "↑" : "↓"}</span>
      {Math.abs(value).toFixed(1)}%
    </span>
  );
}
