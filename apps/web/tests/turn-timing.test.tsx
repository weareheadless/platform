import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TurnTimingLine } from "@/components/turn-timing";

/**
 * "Why did that take nine minutes?" is asked in the chat, so the answer in the chat carries the
 * measurement: how long she waited, how many steps the turn took, and where the time went — in
 * words about her site, never about the machinery that changed it.
 */

const timing = {
  ms: 8 * 60_000 + 39_000,
  tools: 38,
  phases: [
    { label: "waiting to start", ms: 200 },
    { label: "starting OpenCode", ms: 6_950 },
    { label: "the turn's own work", ms: 8 * 60_000 + 30_000 },
    { label: "inside tool calls", ms: 6 * 60_000 + 40_000 },
  ],
};

describe("the line under an answer", () => {
  it("says the wait she felt and how much work it was", () => {
    const html = renderToStaticMarkup(
      <TurnTimingLine timing={timing} askedAt="2026-12-10T20:02:24.000Z" answeredAt="2026-12-10T20:11:07.000Z" />,
    );
    expect(html).toContain("8 min 43 s");
    expect(html).toContain("38 steps");
  });

  it("names the time before the workspace had it rather than folding it into the total", () => {
    const html = renderToStaticMarkup(
      <TurnTimingLine timing={timing} askedAt="2026-12-10T20:02:00.000Z" answeredAt="2026-12-10T20:11:07.000Z" />,
    );
    // 9 min 7 s waited, 8 min 39 s measured by the workspace: 28 s is the dashboard's own delay.
    expect(html).toContain("waiting for the assistant to pick it up");
    expect(html).toContain("28 s");
  });

  it("keeps the workspace's own machinery out of her chat", () => {
    const html = renderToStaticMarkup(
      <TurnTimingLine timing={timing} askedAt="2026-12-10T20:02:24.000Z" answeredAt="2026-12-10T20:11:07.000Z" />,
    );
    expect(html).not.toContain("OpenCode");
    expect(html).not.toContain("tool calls");
    expect(html).toContain("thinking and changing the site");
  });

  it("shows nothing for a turn that measured nothing", () => {
    const html = renderToStaticMarkup(
      <TurnTimingLine timing={null} askedAt="2026-12-10T20:02:24.000Z" answeredAt="2026-12-10T20:11:07.000Z" />,
    );
    expect(html).toBe("");
  });
});
