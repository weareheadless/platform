import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SectionNav, WorkspaceSections } from "@/components/section-nav";

const route = vi.hoisted(() => ({ path: "", query: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.query),
}));

describe("owner Marketing navigation", () => {
  it("leaves the briefing free of duplicate workspace tabs", () => {
    route.path = "/c/studio/marketing";
    expect(renderToStaticMarkup(<WorkspaceSections customerId="studio" />)).toBe("");
  });
  it("puts Marketing in the main rail and keeps operator Activity out of the owner rail", () => {
    route.path = "/c/studio/site/site-a";
    const rail = renderToStaticMarkup(<SectionNav fallbackCustomer="studio" operator={false} />);
    expect(rail).toContain('href="/c/studio/marketing?siteId=site-a"');
    for (const route of ["/updates", "/seo", "/content", "/jobs", "/runs"]) {
      expect(rail).not.toContain(`href="/c/studio${route}"`);
    }
  });

  it("retains the legacy destinations and the returning website without changing their scopes", () => {
    route.path = "/c/studio/jobs/job-1";
    route.query = "marketingSite=site-a";
    const tabs = renderToStaticMarkup(<WorkspaceSections customerId="studio" />);
    expect(tabs).toContain('href="/c/studio/marketing?siteId=site-a"');
    expect(tabs).toContain('href="/c/studio/marketing/conversation?siteId=site-a"');
    expect(tabs).toContain('href="/c/studio/content?marketingSite=site-a"');
    expect(tabs).toContain('href="/c/studio/seo?marketingSite=site-a"');
    expect(tabs).toContain('href="/c/studio/updates?marketingSite=site-a"');
    expect(tabs).toContain("All websites");
  });

  it("moves Pages and Automation history into Website without losing site scope for Pages", () => {
    route.path = "/c/studio/site/site-a/edit";
    route.query = "";
    const tabs = renderToStaticMarkup(<WorkspaceSections customerId="studio" />);
    expect(tabs).toContain('aria-label="Website sections"');
    expect(tabs).toContain('href="/c/studio/site/site-a/cms"');
    expect(tabs).toContain('href="/c/studio/autopilot?siteId=site-a"');
  });
});
