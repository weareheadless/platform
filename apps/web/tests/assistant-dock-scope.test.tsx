import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ pathname: "/c/acct/feed", query: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams(route.query),
}));
vi.mock("@/app/c/[customerId]/assistant-actions", () => ({
  readAssistantAction: vi.fn(),
  askAssistantAction: vi.fn(),
}));

import type { AssistantView } from "@/app/c/[customerId]/assistant-actions";
import { AssistantDock, CHOOSE_LINES, chooseSiteHref, viewFor } from "@/components/assistant-dock";
import { destinationHref, PRIMARY } from "@/components/section-nav";

const dock = readFileSync(new URL("../src/components/assistant-dock.tsx", import.meta.url), "utf8");

const view = (requested: string | null, siteId = requested ?? "s1"): AssistantView => ({
  kind: "conversation", requested, siteId, siteName: siteId, messages: [], working: false, gaps: [],
});

describe("assistant scope in the panel", () => {
  it("asks the server about the top bar's selection on every read, poll and turn", () => {
    expect(dock).toMatch(/requested = scopeOf\(pathname, query\)\.siteId/);
    expect(dock.match(/readAssistantAction\(customerId, requested\)/g)).toHaveLength(2);
    expect(dock).toContain("askAssistantAction(customerId, conversation.siteId, text)");
    for (const key of ["analytics", "settings", "marketing"]) {
      expect(destinationHref(PRIMARY.find(item => item.key === key)!, "acct", "s2", true)).toBe(`/c/acct/${key}?siteId=s2`);
    }
  });

  it("stale: drops a late view for another selection, keeps the one asked for", () => {
    expect(viewFor("s2", view("s1"))).toBeNull();
    expect(viewFor("s2", view("s2", "s1"))).toBeNull();
    expect(viewFor(null, view("s1"))).toBeNull();
    expect(viewFor("s2", view("s2"))).toMatchObject({ siteId: "s2" });
    expect(viewFor(null, view(null, "only"))).toMatchObject({ siteId: "only" });
  });

  it("clears everything read for the last website when the selection changes", () => {
    // The panel is keyed by the selection: messages, a running turn, a seeded question and an error
    // all belong to the old instance. Only `open` lives above it.
    expect(dock).toContain("key={JSON.stringify([props.customerId, requested])}");
    const panel = dock.slice(dock.indexOf("function DockPanel"));
    expect(panel).toMatch(/useState<AssistantView \| null>\(null\)/);
    const scope = dock.slice(dock.indexOf("function DockScope"), dock.indexOf("function DockPanel"));
    expect(scope.match(/useState/g)).toHaveLength(1);
    expect(scope).toContain("const [open, setOpen] = useState(false)");
  });

  it("no selection: offers the owner's websites as links to the same screen, and never sends", () => {
    expect(chooseSiteHref("/c/acct/analytics", new URLSearchParams("tab=week&marketingSite=old"), "s2")).toBe("/c/acct/analytics?tab=week&siteId=s2");
    expect(chooseSiteHref("/c/acct/site/s1/leads", null, "s2")).toBe("/c/acct/site/s2/leads");
    expect(CHOOSE_LINES.choose).toMatch(/nothing is sent until you do/);
    expect(dock).toContain("disabled={working || !conversation}");
  });

  it("renders closed with no read on any screen, including a query-scoped one", () => {
    route.pathname = "/c/acct/marketing";
    route.query = "siteId=s2";
    const html = renderToStaticMarkup(<AssistantDock customerId="acct" needsRecord={false} />);
    expect(html).toContain('class="assistant-trigger"');
    expect(html).toContain("Talk to Marketing");
    expect(html).not.toContain("Who should answer");
    for (const [path, action] of [["feed", "Ask about today"], ["analytics", "Ask Analytics"],
      ["site/s2/leads", "Ask about leads"], ["settings", "Ask for help"]] as const) {
      route.pathname = `/c/acct/${path}`;
      expect(renderToStaticMarkup(<AssistantDock customerId="acct" needsRecord={false} />)).toContain(action);
    }
    route.pathname = "/c/acct/site/s1/edit";
    expect(renderToStaticMarkup(<AssistantDock customerId="acct" needsRecord={false} />)).toBe("");
  });
});
