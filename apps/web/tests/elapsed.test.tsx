import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Elapsed } from "@/components/elapsed";

/**
 * A running turn has a number on it before its answer exists. The clock is not rendered on the
 * server (it would be stale on hydration), so the server's markup is the empty marker and the
 * client fills it once a second.
 */
describe("a running turn's duration", () => {
  it("reserves its place in the line, so the text does not jump when it starts ticking", () => {
    const html = renderToStaticMarkup(<Elapsed since="2026-12-10T20:02:24.000Z" />);
    expect(html).toContain('class="chat-elapsed"');
  });

  it("renders nothing when there is no message to count from", () => {
    expect(renderToStaticMarkup(<Elapsed since={null} />)).toBe("");
    expect(renderToStaticMarkup(<Elapsed since="not a date" />)).toBe("");
  });
});
