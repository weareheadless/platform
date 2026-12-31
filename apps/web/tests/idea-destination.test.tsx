import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketingReturnQuery } from "../src/app/c/[customerId]/marketing-return-context";

const mocks = vi.hoisted(() => ({
  site: vi.fn(),
  send: vi.fn(async () => {}),
  button: vi.fn(),
}));

vi.mock("next/link", () => ({ default: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({}) }));
vi.mock("@/lib/db", () => ({ db: async () => ({
  prepare: () => ({ bind: () => ({ first: async () => ({ name: "Fixture account", domain: null }) }) }),
}) }));
vi.mock("@/lib/views", () => ({ readBindings: async () => [] }));
vi.mock("@/lib/crawlseo-refs", () => ({ readCrawlseoRefs: async () => ({ project: "fixture-project" }) }));
vi.mock("@/lib/crawlseo", () => ({
  platformOf: () => "Hosted website",
  readBrief: async () => ({
    title: "Explain the offer", pageUrl: "https://older.example.test/pricing",
    status: "detected", action: "State what is included.", successMeasure: "The page describes the offer.",
    pageQueries: [], executions: [],
  }),
}));
vi.mock("@/lib/autopilot-log", () => ({ readAction: async () => null }));
vi.mock("@/lib/sites", () => ({ readSiteForPage: mocks.site }));
vi.mock("@platform/prompt", () => ({ renderAgentPrompt: () => "Fixture instructions" }));
vi.mock("@/components/action-button", () => ({
  ActionButton: (props: { action: () => Promise<void>; label: string }) => {
    mocks.button(props);
    return <button>{props.label}</button>;
  },
}));
vi.mock("../src/app/c/[customerId]/opportunities/implement-action", () => ({ implementIdeaAction: mocks.send }));
vi.mock("../src/app/c/[customerId]/opportunities/write-article-action", () => ({ writeArticleAction: async () => {} }));
vi.mock("../src/app/c/[customerId]/opportunities/[opportunityId]/copy-prompt", () => ({ CopyPrompt: () => null }));

import IdeaPage from "../src/app/c/[customerId]/opportunities/[opportunityId]/page";

async function idea(query: MarketingReturnQuery = {}) {
  return renderToStaticMarkup(await IdeaPage({
    params: Promise.resolve({ customerId: "fixture", opportunityId: "recommendation" }),
    searchParams: Promise.resolve(query),
  }));
}

describe("the recommendation editor destination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("React", React);
    mocks.site.mockResolvedValue({
      id: "older", status: "ready", domain: "older.example.test", url: "https://fixture-host.example.test",
    });
  });

  it("shows and pins the exact destination and gives explicit siteId precedence", async () => {
    const html = await idea({ siteId: "older", marketingSite: "newer" });
    expect(html).toContain("Project-wide recommendation");
    expect(html).toContain("Editor destination: <strong>older.example.test</strong>");
    expect(html).toContain('href="/c/fixture/seo?marketingSite=older"');
    expect(html).toContain("Send to site editor");
    expect(mocks.site).toHaveBeenCalledWith(expect.anything(), "fixture", "https://older.example.test/pricing");
    const send = mocks.button.mock.calls.find(([props]) => props.label === "Send to site editor")?.[0].action;
    expect(send).toBeTypeOf("function");
    await send();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("fixture", "recommendation", "older", ["older"]);
  });

  it("still offers Send from a direct link with a unique destination and no selection", async () => {
    expect(await idea()).toContain("Send to site editor");
  });

  it.each([
    { marketingSite: "newer" },
    { siteId: "", marketingSite: "older" },
    { siteId: ["older", "older"] },
    { siteId: " older " },
  ])("withholds Send, but not article writing, for %j", async (query) => {
    const html = await idea(query);
    expect(html).toContain("Editor destination: <strong>older.example.test</strong>");
    expect(html).not.toContain("Send to site editor");
    expect(html).toContain("Write the article");
  });

  it("renders no editor Send when the resolver cannot identify a unique destination", async () => {
    mocks.site.mockResolvedValue(null);
    const html = await idea({ marketingSite: "older" });
    expect(html).toContain("match exactly one website");
    expect(html).not.toContain("Send to site editor");
    expect(html).toContain('href="/c/fixture/seo?marketingSite=older"');
  });
});
