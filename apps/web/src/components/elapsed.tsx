"use client";

import { useEffect, useState } from "react";

import { formatDuration } from "@/lib/workspace-timings";

/**
 * How long a running turn has been running, counted from the message it is answering.
 *
 * A long wait with no number on it reads as a hang; the measured line under an answer only exists
 * once the answer does. This is the same measurement, before it lands: the workspace's own span
 * and the dashboard's delay are not separated here because the turn is still moving, but the
 * duration is real — it is the gap between her message and now, ticking once a second.
 *
 * Nothing is rendered on the server: a clock at render time would be stale by hydration and a
 * mismatch. It appears on the client, at once.
 */
export function Elapsed({ since }: { since: string | null | undefined }) {
  const start = since ? Date.parse(since) : Number.NaN;
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!Number.isFinite(start)) return;
    // The first tick is a timeout, not a direct setState in the effect: the client paints the same
    // empty marker the server did, then the number appears, so hydration never differs.
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [start]);

  if (!Number.isFinite(start)) return null;
  return (
    <span className="chat-elapsed">
      {now === null ? null : ` · ${formatDuration(Math.max(0, now - start))}`}
    </span>
  );
}
