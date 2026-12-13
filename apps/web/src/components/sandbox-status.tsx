"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { RefreshWhile } from "@/components/refresh-while";
import type { SandboxState } from "@/lib/site-agent-api";

/**
 * The owner's one line about her workspace: stopped, starting, ready, busy, or broken.
 *
 * It is the only place a sandbox is mentioned, and it is deliberately quiet — a sentence above
 * the composer, not a card, a badge or a set of controls. The coordinator answers the state on
 * the page load and after every turn; a workspace that says nothing leaves no trace on the page,
 * which is what lets this ship before the coordinator does.
 */
const TEXT: Record<SandboxState["state"], string> = {
  absent: "Starts when you send a message",
  // No number: a wake from a snapshot is ~20 s, the first ever start of a tenant is ~2 min
  // (clone, `npm ci`, prepare). A number that is right in the common case is still a lie in
  // the one case the owner is most likely to be watching.
  starting: "Starting your workspace",
  ready: "Ready",
  working: "Working",
  failed: "Could not start — try again",
};

/** The sentence for a state, or none when the coordinator said nothing. */
export function sandboxText(state?: SandboxState["state"] | null): string | null {
  return state ? TEXT[state] ?? null : null;
}

/** The line itself, without state or effects, so its wording and retry can be checked directly. */
export function SandboxLine({ state, onRetry }: { state?: SandboxState["state"] | null; onRetry?: () => void }) {
  const text = sandboxText(state);
  if (!text) return null;
  return (
    <div className="chat-history" data-sandbox={state}>
      {state === "failed" ? (
        <button type="button" className="btn-quiet" onClick={onRetry}>
          {text}
        </button>
      ) : (
        <p className="muted small">{text}</p>
      )}
    </div>
  );
}

/** Whether opening the chat should start the workspace: only a stopped one, or one nobody described. */
export function shouldWake(state?: SandboxState["state"] | null): boolean {
  return !state || state === "absent";
}

/**
 * Opening the chat starts a stopped workspace, once, without waiting for the answer: by the time
 * the owner has written her first sentence it is already coming up. A workspace that is already
 * coming up, ready, busy or broken is left alone: a failure's retry is the owner's decision, not a
 * loop. The wake answers only when the container does (or when this request's own ten seconds run
 * out), so the page is refreshed after it: the sentence then reads what the coordinator says, and a
 * starting workspace keeps polling until it is ready.
 */
export function SandboxStatus({
  sandbox,
  wake,
}: {
  sandbox?: SandboxState | null;
  wake: () => Promise<void>;
}) {
  const router = useRouter();
  const asked = useRef(false);
  const awake = !shouldWake(sandbox?.state);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    if (awake) return;
    void wake()
      .catch(() => undefined)
      .then(() => router.refresh());
  }, [awake, wake, router]);
  return (
    <>
      <SandboxLine
        state={sandbox?.state}
        onRetry={() => {
          void wake()
            .catch(() => undefined)
            .then(() => router.refresh());
        }}
      />
      {sandbox?.state === "starting" ? <RefreshWhile ms={3000} /> : null}
    </>
  );
}
