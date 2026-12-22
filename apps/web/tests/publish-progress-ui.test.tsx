import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PublishProgress } from "@/components/publish-progress";
import {
  PUBLISH_PROGRESS_LABELS,
  PUBLISH_PROGRESS_STEPS,
  type PublishProgressView,
} from "@/lib/publish-progress";

function view(overrides: Partial<PublishProgressView> = {}): PublishProgressView {
  return {
    phase: "running",
    kind: "release",
    steps: [
      { key: "verify", label: "Verify", status: "done" },
      { key: "build", label: "Build", status: "current" },
      { key: "upload", label: "Upload", status: "pending" },
      { key: "swap", label: "Swap", status: "pending" },
      { key: "verify-live", label: "Verify live", status: "pending" },
    ],
    currentStep: "build",
    currentLabel: "Build",
    completed: 1,
    total: PUBLISH_PROGRESS_STEPS.length,
    startedAt: "2026-12-22T10:00:00.000Z",
    finishedAt: null,
    url: null,
    error: null,
    ...overrides,
  };
}

describe("PublishProgress", () => {
  it("draws the real current step, completed-step bar and elapsed time while running", () => {
    const html = renderToStaticMarkup(
      <PublishProgress
        view={view()}
        now={Date.parse("2026-12-22T10:01:05.000Z")}
      />,
    );
    expect(html).toContain("Publishing · Build");
    expect(html).toContain("Elapsed 1m 05s");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-valuemax="5"');
    expect(html).toContain('style="width:20%"');
    expect(html).toContain("Step 2 of 5 · Build · elapsed 1m 05s");
    for (const step of PUBLISH_PROGRESS_STEPS) expect(html).toContain(PUBLISH_PROGRESS_LABELS[step]);
    expect(html).toContain('data-status="done"');
    expect(html).toContain('data-status="current"');
    expect(html).not.toMatch(/>[^<]*\d+%/);
  });

  it("ends Live with the published link and no ticking elapsed label after success", () => {
    const html = renderToStaticMarkup(
      <PublishProgress
        view={view({
          phase: "succeeded",
          steps: PUBLISH_PROGRESS_STEPS.map((key) => ({
            key,
            label: PUBLISH_PROGRESS_LABELS[key],
            status: "done",
          })),
          currentStep: "verify-live",
          currentLabel: "Verify live",
          completed: 5,
          finishedAt: "2026-12-22T10:05:00.000Z",
          url: "https://weareheadless.com/",
        })}
        now={Date.parse("2026-12-22T10:10:00.000Z")}
      />,
    );
    expect(html).toContain(">Live<");
    expect(html).toContain("5m 00s");
    expect(html).toContain('href="https://weareheadless.com/"');
    expect(html).toContain('aria-valuenow="5"');
    expect(html).toContain('style="width:100%"');
    expect(html).not.toContain("Elapsed ");
    expect(html).not.toContain("Step 5 of 5");
  });

  it("shows the failure at its real step and stops the bar there", () => {
    const html = renderToStaticMarkup(
      <PublishProgress
        view={view({
          phase: "failed",
          steps: view().steps.map((step) =>
            step.key === "build" ? { ...step, status: "failed" } : step,
          ),
          completed: 1,
          finishedAt: "2026-12-22T10:02:10.000Z",
          error: "npm run build failed",
        })}
        now={Date.parse("2026-12-22T10:10:00.000Z")}
      />,
    );
    expect(html).toContain("Publish failed");
    expect(html).toContain('role="alert"');
    expect(html).toContain("npm run build failed");
    expect(html).toContain("2m 10s");
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('style="width:20%"');
  });

  it("names a rollback as a rollback, not a publish", () => {
    const html = renderToStaticMarkup(
      <PublishProgress
        view={view({ kind: "rollback" })}
        now={Date.parse("2026-12-22T10:00:30.000Z")}
      />,
    );
    expect(html).toContain("Rolling back · Build");
    expect(html).toContain('aria-label="Rollback progress"');
    expect(html).toContain("Elapsed 30s");
  });
});
