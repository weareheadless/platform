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
import { destinationHref, PRIMARY, SectionNav, WorkspaceSitesProvider } from "@/components/section-nav";
import { WorkspaceContext } from "@/components/workspace-context";

const dock = readFileSync(new URL("../src/components/assistant-dock.tsx", import.meta.url), "utf8");

const view = (requested: string | null, siteId = requested ?? "s1"): AssistantView => ({
  kind: "conversation", requested, siteId, siteName: siteId, messages: [], working: false, gaps: [],
});

describe("assistant scope in the panel", () => {
  it("asks the server about the top bar's selection on every read, poll and turn", () => {
    expect(dock).toContain("siteId: requested, refused } = useWorkspaceScope(pathname, query)");
    expect(dock.match(/readAssistantAction\(customerId, requested\)/g)).toHaveLength(2);
    expect(dock).toContain("askAssistantAction(customerId, conversation.siteId, text)");
    for (const key of ["analytics", "settings", "marketing"]) {
      expect(destinationHref(PRIMARY.find(item => item.key === key)!, "acct", "s2", true)).toBe(`/c/acct/${key}?siteId=s2`);
    }
  });

  const ready = { id: "s1", customer_id: "acct", customer_name: "Studio", name: null, status: "ready", url: "https://one.test", domain: null };
  const creating = { ...ready, id: "s2", url: "https://two.test", status: "creating" };
  function shell(section: string, query: string, sites = [ready, creating]) {
    route.pathname = `/c/acct/${section}`;
    route.query = query;
    return renderToStaticMarkup(<WorkspaceSitesProvider sites={sites}>
      <WorkspaceContext customers={[{ id: "acct", name: "Studio" }]} sites={sites} operator={false} fallbackCustomer="acct" />
      <SectionNav fallbackCustomer="acct" operator={false} />
      <AssistantDock customerId="acct" needsRecord={false} />
    </WorkspaceSitesProvider>);
  }

  it("carries the resolved default from Today and ready-only dashboards to both navigation menus", () => {
    for (const html of [shell("feed", "marketingSite=other", [ready]), shell("marketing", ""), shell("analytics", "")]) {
      expect(html).toContain("<small>one.test</small>");
      expect(html.match(/href="\/c\/acct\/site\/s1\/edit"/g)).toHaveLength(2);
      expect(html).toContain('href="/c/acct/site/s1/leads"');
      expect(html).toContain('href="/c/acct/settings?siteId=s1"');
      expect(html).toContain('class="assistant-trigger"');
    }
  });

  it.each(["", "siteId=", "siteId=s1&siteId=s2", "siteId=s1&siteId=s1", "siteId=foreign", "marketingSite=s1"])(
    "offers no conversation or preselected sibling from an unresolved Today (%s)", query => {
      const html = shell("feed", query);
      expect(html).toContain("<small>Choose a website</small>");
      expect(html).not.toContain('class="assistant-trigger"');
      expect(html).not.toMatch(/\/site\/s[12]\/edit|analytics\?siteId=|foreign/);
    },
  );

  it("honours an explicit provisioning site and refuses to replace it with a ready sibling on Marketing", () => {
    const html = shell("feed", "siteId=s2");
    expect(html).toContain("<small>two.test</small>");
    expect(html).toContain('href="/c/acct/marketing?siteId=s2"');
    expect(shell("marketing", "siteId=s2")).not.toContain('class="assistant-trigger"');
  });

  it.each(PRIMARY)("never opens a conversation for malformed selections in $label", ({ key }) => {
    for (const query of ["siteId=+s1+", "siteId=s1&siteId=s1", "siteId=", "siteId=foreign"]) {
      const html = shell(key, query, [ready]);
      expect(html).not.toContain('class="assistant-trigger"');
      expect(html).not.toContain("/site/s1/edit");
    }
  });

  it.each(["settings", "cms", "updates", "seo"])("keeps the switcher, assistant and page together on %s", section => {
    const missing = shell(section, "");
    expect(missing).toContain("<small>Choose a website</small>");
    expect(missing).not.toContain('class="assistant-trigger"');
    const selected = shell(section, "siteId=s1&write=unavailable");
    expect(selected).toContain(`href="/c/acct/${section}?siteId=s2"`);
    expect(selected).toContain("<small>one.test</small>");
    expect(selected).not.toContain("write=unavailable");
    expect(shell(section, "marketingSite=s1").includes("<small>one.test</small>")).toBe(["updates", "seo"].includes(section));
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
