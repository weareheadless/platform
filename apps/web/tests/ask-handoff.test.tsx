import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AskWebsiteChange } from "@/components/ask-website-change";
import { draftFits, HANDOFF_MAX, readOpenDetail, websiteChangeDraft } from "@/lib/ask-handoff";

describe("from a Marketing finding or reply to Website", () => {
  it("keeps long findings intact for editing, including the review instruction", () => {
    const draft = websiteChangeDraft({ title: "Page", observation: "x".repeat(HANDOFF_MAX) });
    expect(readOpenDetail({ ask: draft }).ask).toBe(draft);
    expect(draft.length).toBeGreaterThan(HANDOFF_MAX);
    expect(draft.endsWith("Don’t publish anything.")).toBe(true);
  });

  it("writes a reviewable draft from the team's words", () => {
    const draft = websiteChangeDraft({ title: "Show March availability", observation: "Visitors ask about dates.", change: "Add a dates block." });
    expect(draft).toContain("“Show March availability”");
    expect(draft).toContain("The team observed: Visitors ask about dates.");
    expect(draft).toContain("What the team would do: Add a dates block.");
    expect(draft).toMatch(/as a draft for me to review\. Don’t publish anything\./);
  });

  it("pins the draft to its website: it never fills another website's composer", () => {
    expect(draftFits("site-a", "site-a")).toBe(true);
    expect(draftFits("site-a", "site-b")).toBe(false);
    expect(draftFits("site-a", null)).toBe(false);
    expect(draftFits(null, "site-b")).toBe(true);
    expect(readOpenDetail({ ask: "  ", siteId: 3 })).toEqual({ ask: null, siteId: null });
    expect(readOpenDetail({ ask: "Fix it", siteId: "site-a" })).toEqual({ ask: "Fix it", siteId: "site-a" });
  });

  it("never converts an incomplete sourced request to an ordinary draft", () => {
    const transfer = { source: "reply", designation: "grant", requestId: "request" };
    const detail = { ask: "Review", siteId: "site-a", ...transfer };
    expect(readOpenDetail(detail)).toEqual({ ask: "Review", siteId: "site-a", transfer });
    for (const key of Object.keys(detail)) {
      expect(readOpenDetail({ ...detail, [key]: undefined })).toEqual({ ask: null, siteId: null });
    }
  });

  it("uses a button with no link, form or text in a URL", () => {
    const html = renderToStaticMarkup(<AskWebsiteChange siteId="site-a" title="Secret plan" observation="Private detail" />);
    expect(html).toContain('type="button"');
    expect(html).not.toMatch(/<a |<form|href=|action=/);
    expect(html).not.toContain("Private detail");
    expect(html).toContain("Nothing is sent until you press Send.");
    for (const panel of ["assistant-dock", "specialist-panel"]) {
      const source = readFileSync(new URL(`../src/components/${panel}.tsx`, import.meta.url), "utf8");
      expect(source).not.toMatch(/[?&](ask|text|body|draft|message)=/);
      expect(source).not.toMatch(/router\.push|location\.(href|assign)/);
    }
  });
});
