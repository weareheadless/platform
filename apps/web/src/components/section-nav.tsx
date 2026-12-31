"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, Suspense, useContext, useEffect, useRef, type ReactNode } from "react";

import { Icon } from "@/components/icon";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import type { SwitcherSite } from "@/lib/sites";

export const PRIMARY = [
  { key: "feed", label: "Today", icon: "inbox", site: true },
  { key: "leads", label: "Leads", icon: "newsletter", site: true },
  { key: "website", label: "Website", icon: "website", site: true },
  { key: "marketing", label: "Marketing", icon: "spark", site: false },
  { key: "analytics", label: "Analytics", icon: "pulse", site: false },
  { key: "settings", label: "Settings", icon: "gear", site: false },
];

export const ACTIVITY = { key: "runs", label: "Activity", icon: "pulse", site: false };
export type SectionItem = (typeof PRIMARY)[number];
type Item = SectionItem;
const MARKETING = new Set(["marketing", "seo", "updates", "content", "jobs"]);
const WEBSITE = new Set(["website", "pages", "autopilot", "history", "editor"]);
export const SITE_WORKSPACES = new Set(["feed", "leads", "website", "settings", "pages", "updates", "seo", "marketing", "analytics"]);

/** The section a path is in, and the site it names (when it is a site screen). */
export function sectionOf(pathname: string): { section: string; siteId: string | null } {
  const site = pathname.match(/^\/c\/[^/]+\/site\/([^/]+)(?:\/([^/]+))?/);
  if (site) {
    const siteId = site[1]!;
    const rest = site[2];
    if (rest === "edit") return { section: "website", siteId };
    if (rest === "cms") return { section: "pages", siteId };
    if (rest) return { section: rest, siteId };
    return { section: "feed", siteId };
  }
  const section = pathname.split("/")[3] ?? "";
  if (section === "opportunities") return { section: "seo", siteId: null };
  if (section === "cms") return { section: "pages", siteId: null };
  return { section, siteId: null };
}

export function hrefFor(item: Item, customerId: string, siteId: string | null): string {
  if (!item.site && siteId) return `/c/${customerId}/${item.key}?siteId=${encodeURIComponent(siteId)}`;
  if (!item.site) return `/c/${customerId}/${item.key}`;
  if (siteId) siteId = encodeURIComponent(siteId);
  // Without an explicit site, the destination handles selection and onboarding.
  if (item.key === "feed") return siteId ? `/c/${customerId}/site/${siteId}` : `/c/${customerId}/feed`;
  if (item.key === "website") return siteId ? `/c/${customerId}/site/${siteId}/edit` : `/c/${customerId}/website`;
  if (item.key === "leads") return siteId ? `/c/${customerId}/site/${siteId}/leads` : `/c/${customerId}/leads`;
  return `/c/${customerId}/${item.key}`;
}

/** The primary destination a section belongs to: SEO, Posts and Jobs are in Marketing. */
export function primaryOf(section: string): string {
  return MARKETING.has(section) ? "marketing" : WEBSITE.has(section) ? "website" : section;
}

/** Share the switcher's inventory with navigation and conversations. The server rechecks ownership. */
const WorkspaceSites = createContext<SwitcherSite[] | undefined>(undefined);

export function WorkspaceSitesProvider({ sites, children }: { sites: SwitcherSite[]; children: ReactNode }) {
  return <WorkspaceSites value={sites}>{children}</WorkspaceSites>;
}

export function useWorkspaceScope(pathname: string, query: URLSearchParams | null) {
  return scopeOf(pathname, query, useContext(WorkspaceSites));
}

export function scopeOf(pathname: string, query: URLSearchParams | null, sites?: SwitcherSite[]) {
  const { section, siteId: pathSite } = sectionOf(pathname);
  const customer = pathname.match(/^\/c\/([^/]+)/)?.[1];
  const result = (siteId: string | null, refused = false) => ({ section, siteId, fromPath: Boolean(pathSite), refused });
  if (customer === "all") return result(null);
  const readyOnly = section === "marketing" || section === "analytics";
  const eligible = sites?.filter(s => s.customer_id === customer && (!readyOnly || s.status === "ready"));
  if (pathSite) return eligible && !eligible.some(s => s.id === pathSite) ? result(null, true) : result(pathSite);
  if (!query) return result(null, true);
  // Only the legacy Marketing subpages use marketingSite as their return context.
  const legacy = MARKETING.has(section) && section !== "marketing";
  const values = query.getAll(legacy && !query.has("siteId") ? "marketingSite" : "siteId");
  if (eligible && (values.length || SITE_WORKSPACES.has(section))) {
    const selection = resolveDashboardSiteSelection(eligible.map(s => s.id), values.length > 1 ? values : values[0]);
    return selection.ok ? result(selection.siteId) : result(null, true);
  }
  if (values.length > 1 || values[0] === "" || values[0]?.trim() !== values[0]) return result(null, true);
  return result(values[0] ?? null);
}

/** A destination's link. Today lives on /feed; a site carried by query is named there too. */
export function destinationHref(item: Item, customerId: string, siteId: string | null, fromPath: boolean): string {
  if (item.key === "feed" && siteId && !fromPath) return `/c/${customerId}/feed?siteId=${encodeURIComponent(siteId)}`;
  return hrefFor(item, customerId, siteId);
}

type NavProps = { fallbackCustomer: string; operator: boolean };

/**
 * The six owner destinations (and the operator's Activity) in the top bar: inline links on a wide
 * screen, a "Sections" menu below 1000px. One component, one rule for scope and the current marker.
 */
export function SectionNav(props: NavProps) {
  // Reading the query suspends a static render; until it resolves the links carry the path's site.
  return (
    <Suspense fallback={<SectionLinks {...props} query={null} />}>
      <ScopedSectionLinks {...props} />
    </Suspense>
  );
}

function ScopedSectionLinks(props: NavProps) {
  const query = useSearchParams();
  return <SectionLinks {...props} query={query} />;
}

function SectionLinks({ fallbackCustomer, operator, query }: NavProps & { query: URLSearchParams | null }) {
  const pathname = usePathname();
  const mobileRef = useRef<HTMLDetailsElement>(null);
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const { section: active, siteId, fromPath } = useWorkspaceScope(pathname, query);
  const items = operator ? [...PRIMARY, ACTIVITY] : PRIMARY;
  const primary = primaryOf(active);
  const title = TITLES[active] ?? "Workspace";

  // A choice closes the menu; so does moving to another page.
  useEffect(() => {
    if (mobileRef.current) mobileRef.current.open = false;
  }, [pathname]);

  return (
    <>
    <nav className="rail-nav desktop-sections" aria-label="Sections">
      {items.map((item) => (
        <Link key={item.key} href={destinationHref(item, customerId, siteId, fromPath)} aria-current={primary === item.key ? "page" : undefined} className="rail-link">
          <span className="rail-icon">
            <Icon name={item.icon} size={21} />
          </span>
          <span className="rail-label">{item.label}</span>
        </Link>
      ))}
    </nav>
    <details className="mobile-sections" ref={mobileRef}>
      <summary aria-label={`Sections. Current: ${title}`}><span>{title}</span><span className="mobile-sections-label" aria-hidden="true">⌄</span></summary>
      <nav aria-label="Mobile sections">
        {items.map(item => <Link key={item.key} href={destinationHref(item, customerId, siteId, fromPath)} aria-current={primary === item.key ? "page" : undefined}>
          <Icon name={item.icon} size={18} /><span>{item.label}</span><span aria-hidden="true">{primary === item.key ? "●" : "↗"}</span>
        </Link>)}
      </nav>
    </details>
    </>
  );
}

export function WorkspaceSections({ customerId }: { customerId: string }) {
  const pathname = usePathname();
  const query = useSearchParams();
  const { section, siteId } = useWorkspaceScope(pathname, query);
  const base = `/c/${encodeURIComponent(customerId)}`;
  if (MARKETING.has(section)) {
    const conversation = pathname.endsWith("/marketing/conversation");
    // The briefing links to each workspace where it becomes relevant.
    if (section === "marketing" && !conversation) return null;
    const selected = siteId;
    const suffix = selected ? `?siteId=${encodeURIComponent(selected)}` : "";
    const returnScope = selected ? `?marketingSite=${encodeURIComponent(selected)}` : "";
    const items = [
      { label: "Overview", href: `${base}/marketing${suffix}`, active: section === "marketing" && !conversation },
      { label: "Conversation", href: `${base}/marketing/conversation${suffix}`, active: conversation },
      { label: "Posts & emails", href: `${base}/content${returnScope}`, active: section === "content" },
      { label: "SEO", href: `${base}/seo${returnScope}`, active: section === "seo" },
      { label: "Research", href: `${base}/updates${returnScope}`, active: section === "updates" && !["activity", "site", "search"].includes(query.get("kind") ?? "") },
      { label: "Work & schedules", href: `${base}/jobs${returnScope}`, active: section === "jobs" },
    ];
    return <>
      <nav className="workspace-sections" aria-label="Marketing sections">
        {items.map(({ label, href, active }) => <Link key={label} href={href} aria-current={active ? "page" : undefined}>{label}</Link>)}
      </nav>
      {section === "content" || section === "jobs" ? <p className="meta">All websites</p> : null}
    </>;
  }
  if (WEBSITE.has(section)) {
    const items = [
      { label: "Website", href: siteId ? `${base}/site/${siteId}/edit` : `${base}/website`, active: section === "website" },
      { label: "Pages", href: siteId ? `${base}/site/${siteId}/cms` : `${base}/cms`, active: section === "pages" },
      { label: "Automation history", href: siteId ? `${base}/autopilot?siteId=${encodeURIComponent(siteId)}` : `${base}/autopilot`, active: section === "autopilot" },
    ];
    return <nav className="workspace-sections" aria-label="Website sections">
      {items.map(({ label, href, active }) => <Link key={label} href={href} aria-current={active ? "page" : undefined}>{label}</Link>)}
    </nav>;
  }
  return null;
}

const TITLES: Record<string, string> = {
  feed: "Today",
  updates: "Market research",
  website: "Website",
  marketing: "Marketing",
  seo: "SEO",
  analytics: "Analytics",
  autopilot: "Autopilot",
  leads: "Leads",
  pages: "Pages",
  content: "Posts",
  jobs: "Jobs",
  overview: "Today",
  settings: "Settings",
  runs: "Activity",
};

/** The section's name in the top strip. */
export function SectionTitle() {
  const pathname = usePathname();
  return <span className="strip-section">{TITLES[sectionOf(pathname).section] ?? ""}</span>;
}
