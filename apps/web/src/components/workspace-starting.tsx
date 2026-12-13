"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { RefreshWhile } from "@/components/refresh-while";

/**
 * What the window shows while the workspace and the change's preview are coming up.
 *
 * The container is a real machine that starts, copies the site and builds the revision, and the
 * owner deserves to see that happening in the place the site will appear — not an empty frame, and
 * not a page that takes half a minute to finish loading. The window is drawn at once; this fills
 * it, says which of the two things is being waited for, and re-reads the workspace until it can
 * show the change itself.
 */
export type StartPhase = "workspace" | "preview" | "failed";

const TITLE: Record<StartPhase, string> = {
  workspace: "Starting your workspace",
  preview: "Preparing your preview",
  failed: "Your workspace could not start",
};

export function WorkspaceStarting({
  phase,
  cold,
  prepare,
  preview,
}: {
  phase: StartPhase;
  /** No snapshot to wake from: this container is being built for the first time. */
  cold: boolean;
  prepare: () => Promise<void>;
  /** What is being prepared, in the owner's words: the change's own first line. */
  preview?: string | null;
}) {
  const router = useRouter();
  const asked = useRef(false);
  useEffect(() => {
    /* The workspace's own preparation, asked once: the container may hold this change without
       having built its preview (a fresh disk), and `prepare` is idempotent by content. */
    if (asked.current || phase !== "preview") return;
    asked.current = true;
    void prepare()
      .catch(() => undefined)
      .then(() => router.refresh());
  }, [phase, prepare, router]);

  /* Which of the three steps is behind us, which is happening, and which is still to come. A
     failure marks the workspace step and leaves the rest alone: nothing after it will happen. */
  const order = { workspace: 0, preview: 1, failed: 0 } as const;
  const step = (name: string, index: number): string => {
    if (phase === "failed") return name === "workspace" ? "failed" : "";
    const at = order[phase];
    return index < at ? "done" : index === at ? "now" : "";
  };

  const detail =
    phase === "failed"
      ? "Send the message again, or reload this page — your files are safe."
      : phase === "preview"
        ? `${preview ? `“${preview}” — ` : ""}your site's own runtime is building this revision. Usually half a minute.`
        : cold
          ? "This is the first start. Your site is copied into it and installed once, which takes a minute or two."
          : "Waking the workspace that holds your site's files. A few seconds.";

  return (
    <div className="viewer" data-phase={phase}>
      <div className="bezel bezel-fill">
        <div className="bezel-core">
          <div className="init" role="status" aria-live="polite">
            <span className="init-pulse" aria-hidden="true" />
            <b>{TITLE[phase]}</b>
            <p>{detail}</p>
            <ol className="init-steps" data-phase={phase}>
              <li data-state={step("workspace", 0)}>Workspace</li>
              <li data-state={step("preview", 1)}>Preview</li>
              <li data-state={step("ready", 2)}>Ready</li>
            </ol>
          </div>
        </div>
      </div>
      {phase === "failed" ? null : <RefreshWhile ms={2500} />}
    </div>
  );
}
