"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { Icon } from "@/components/icon";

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
  if (item.key === "marketing" && siteId) return `/c/${customerId}/marketing?siteId=${siteId}`;
  if (!item.site) return `/c/${customerId}/${item.key}`;
  // A site screen keeps its site; otherwise the account resolver finds the newest one.
  if (item.key === "feed") return siteId ? `/c/${customerId}/site/${siteId}` : `/c/${customerId}/feed`;
  if (item.key === "website") return siteId ? `/c/${customerId}/site/${siteId}/edit` : `/c/${customerId}/website`;
  // Leads belongs to one site; the account resolver finds the newest, as Today does.
  if (item.key === "leads") return siteId ? `/c/${customerId}/site/${siteId}/leads` : `/c/${customerId}/leads`;
  return `/c/${customerId}/${item.key}`;
}

/** The primary destination a section belongs to: SEO, Posts and Jobs are in Marketing. */
export function primaryOf(section: string): string {
  return MARKETING.has(section) ? "marketing" : WEBSITE.has(section) ? "website" : section;
}

export function SectionNav({ fallbackCustomer, operator }: { fallbackCustomer: string; operator: boolean }) {
  const pathname = usePathname();
  const mobileRef = useRef<HTMLDetailsElement>(null);
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const { section: active, siteId } = sectionOf(pathname);
  const items = operator ? [...PRIMARY, ACTIVITY] : PRIMARY;
  const primary = primaryOf(active);

  // A choice closes the menu; so does moving to another page.
  useEffect(() => {
    if (mobileRef.current) mobileRef.current.open = false;
  }, [pathname]);

  return (
    <>
    <nav className="rail-nav desktop-sections" aria-label="Sections">
      {items.map((item) => (
        <Link key={item.key} href={hrefFor(item, customerId, siteId)} aria-current={primary === item.key ? "page" : undefined} className="rail-link">
          <span className="rail-icon">
            <Icon name={item.icon} size={21} />
          </span>
          <span className="rail-label">{item.label}</span>
        </Link>
      ))}

    </nav>
    <details className="mobile-sections" ref={mobileRef}>
      <summary><span>{TITLES[active] ?? "Workspace"}</span><span className="mobile-sections-label">Sections <span aria-hidden="true">⌄</span></span></summary>
      <nav aria-label="Mobile sections">
        {items.map(item => <Link key={item.key} href={hrefFor(item, customerId, siteId)} aria-current={primary === item.key ? "page" : undefined}>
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
  const { section, siteId } = sectionOf(pathname);
  const base = `/c/${encodeURIComponent(customerId)}`;
  if (MARKETING.has(section)) {
    const conversation = pathname.endsWith("/marketing/conversation");
    // The briefing links to each workspace where it becomes relevant.
    if (section === "marketing" && !conversation) return null;
    const selected = section === "marketing" ? query.get("siteId") : query.get("marketingSite");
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
      {selected && (section === "seo" || section === "updates")
        ? <p className="meta">This workspace uses its own website scope. Returning to Marketing keeps your selection.</p> : null}
    </>;
  }
  if (WEBSITE.has(section)) {
    const items = [
      { label: "Website", href: siteId ? `${base}/site/${siteId}/edit` : `${base}/website`, active: section === "website" },
      { label: "Pages", href: siteId ? `${base}/site/${siteId}/cms` : `${base}/cms`, active: section === "pages" },
      { label: "Automation history", href: `${base}/autopilot`, active: section === "autopilot" },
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
