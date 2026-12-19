export function timeAgo(iso: string | null, nowMs: number = Date.now()): string {
  if (!iso) return "never";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "unknown";
  const deltaSeconds = (nowMs - then) / 1000;
  const future = deltaSeconds < 0;
  const seconds = Math.round(Math.abs(deltaSeconds));
  if (seconds < 90) return future ? "in under a minute" : "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return future ? `in ${minutes} min` : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return future ? `in ${hours} h` : `${hours} h ago`;
  const days = Math.round(hours / 24);
  return future ? `in ${days} d` : `${days} d ago`;
}

export function shortTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().replace("T", " ").slice(0, 16) + "Z";
}

export const STATUS_LABEL: Record<string, string> = {
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  skipped: "skipped",
  waiting_human: "waiting for a person",
  stalled: "stalled",
  unknown: "unknown",
};
