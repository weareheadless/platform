"use client";

import { useEffect, useState } from "react";

import type { PublishProgressView } from "@/lib/publish-progress";

/**
 * The slim publish-progress overlay at the bottom centre of the site stage.
 *
 * Running shows the real current step, the completed/total bar and elapsed time from the stored
 * release row. A successful publish says "Live ✓" for 3 seconds, then unmounts itself and asks
 * the site frame to reload once. A failed publish keeps its error and a dismiss button, which
 * hides it for this page view only.
 */
function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${String(minutes % 60).padStart(2, "0")}m ${String(rest).padStart(2, "0")}s`;
  }
  return minutes > 0
    ? `${minutes}m ${String(rest).padStart(2, "0")}s`
    : `${rest}s`;
}

export function PublishProgress({
  view,
  now,
}: {
  view: PublishProgressView;
  now: number;
}) {
  const running = view.phase === "running";
  const [current, setCurrent] = useState(now);
  const failedKey = `${view.kind}:${view.finishedAt ?? ""}:${view.error ?? ""}`;
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const successKey = `${view.kind}:${view.finishedAt ?? view.url ?? ""}`;
  const [goneFor, setGoneFor] = useState<string | null>(null);
  const gone = view.phase === "succeeded" && goneFor === successKey;
  const dismissed = view.phase === "failed" && dismissedFor === failedKey;
  useEffect(() => {
    if (!running) return;
    const first = setTimeout(() => setCurrent(Date.now()), 0);
    const timer = setInterval(() => setCurrent(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [running]);
  useEffect(() => {
    if (view.phase !== "succeeded" || gone) return;
    const timer = setTimeout(() => {
      setGoneFor(successKey);
      window.dispatchEvent(new Event("wh:frame-reload"));
    }, 3000);
    return () => clearTimeout(timer);
  }, [view.phase, gone, successKey]);

  if (gone || dismissed) return null;
  if (view.phase === "succeeded") {
    return (
      <div className="publishProgress" data-phase="succeeded" data-kind={view.kind} role="status" aria-live="polite">
        <strong className="publishProgressLive">Live ✓</strong>
      </div>
    );
  }
  if (view.phase === "failed") {
    return (
      <div className="publishProgress" data-phase="failed" data-kind={view.kind} role="status" aria-live="polite">
        <div className="publishProgressHead">
          <strong>{view.kind === "rollback" ? "Rollback failed" : "Publish failed"}</strong>
          <button type="button" className="publishProgressDismiss" onClick={() => setDismissedFor(failedKey)}>
            Dismiss
          </button>
        </div>
        <p className="publishProgressDetail publishProgressError" role="alert">
          {view.error ?? "The publish failed."}
        </p>
      </div>
    );
  }

  const started = Date.parse(view.startedAt);
  const elapsed = Number.isFinite(started) ? Math.max(0, current - started) : 0;
  const width =
    view.total > 0
      ? Math.max(0, Math.min(100, (view.completed / view.total) * 100))
      : 0;
  return (
    <div className="publishProgress" data-phase="running" data-kind={view.kind} role="status" aria-live="polite">
      <div className="publishProgressHead">
        <strong>
          {view.kind === "rollback" ? "Rolling back" : "Publishing"} · {view.currentLabel}
        </strong>
        <span className="publishProgressElapsed">{formatElapsed(elapsed)}</span>
      </div>
      <div
        className="publishProgressTrack"
        role="progressbar"
        aria-label={view.kind === "rollback" ? "Rollback progress" : "Publishing progress"}
        aria-valuemin={0}
        aria-valuemax={view.total}
        aria-valuenow={view.completed}
      >
        <span style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}
