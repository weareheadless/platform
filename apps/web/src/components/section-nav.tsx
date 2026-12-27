"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { Icon } from "@/components/icon";

/**
 * The rail. Each place is one job: what happened today, who wrote in, the website itself, the
 * search recommendations, the numbers, the posts we made, the jobs that make them, and settings.
 * The autopilot's record, the pages inside the site and our activity log sit under More, so the
 * rail stays a place to recognise rather than a list to read.
 */
const PRIMARY = [
  { key: "feed", label: "Today", icon: "inbox", site: true },
  { key: "leads", label: "Leads", icon: "newsletter", site: true },
  { key: "updates", label: "Research", icon: "spark", site: false },
  { key: "website", label: "Website", icon: "website", site: true },
  { key: "seo", label: "SEO", icon: "pulse", site: false },
  { key: "analytics", label: "Analytics", icon: "pulse", site: false },
  { key: "content", label: "Posts", icon: "social", site: false },
  { key: "jobs", label: "Jobs", icon: "clock", site: false },
  { key: "settings", label: "Settings", icon: "gear", site: false },
];

const MORE = [
  { key: "autopilot", label: "Autopilot", icon: "spark", site: false, operator: false },
  { key: "pages", label: "Pages", icon: "layers", site: true, operator: false },
  { key: "runs", label: "Activity", icon: "pulse", site: false, operator: true },
];

type Item = (typeof PRIMARY)[number] & { operator?: boolean };

/** The section a path is in, and the site it names (when it is a site screen). */
function sectionOf(pathname: string): { section: string; siteId: string | null } {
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
  // The recommendations were the Website tab once; their links still land on their tab.
  if (section === "opportunities") return { section: "seo", siteId: null };
  return { section, siteId: null };
}

function hrefFor(item: Item, customerId: string, siteId: string | null): string {
  if (item.key === "seo") return `/c/${customerId}/seo`;
  if (!item.site) return `/c/${customerId}/${item.key}`;
  // A site screen keeps its site; otherwise the account resolver finds the newest one.
  if (item.key === "feed") return siteId ? `/c/${customerId}/site/${siteId}` : `/c/${customerId}/feed`;
  if (item.key === "website") return siteId ? `/c/${customerId}/site/${siteId}/edit` : `/c/${customerId}/website`;
  // Leads belongs to one site; the account resolver finds the newest, as Today does.
  if (item.key === "leads") return siteId ? `/c/${customerId}/site/${siteId}/leads` : `/c/${customerId}/leads`;
  if (siteId) return `/c/${customerId}/site/${siteId}/${item.key === "pages" ? "cms" : "edit"}`;
  return `/c/${customerId}/${item.key === "pages" ? "cms" : "opportunities"}`;
}

/** The rail: the places you use, and a quiet More for the rest. */
export function SectionNav({ fallbackCustomer, operator }: { fallbackCustomer: string; operator: boolean }) {
  const pathname = usePathname();
  const moreRef = useRef<HTMLDetailsElement>(null);
  const mobileRef = useRef<HTMLDetailsElement>(null);
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const { section: active, siteId } = sectionOf(pathname);
  const more = MORE.filter((item) => !item.operator || operator);
  const moreActive = more.some((item) => item.key === active);

  // A choice closes the menu; so does moving to another page.
  useEffect(() => {
    if (moreRef.current) moreRef.current.open = false;
    if (mobileRef.current) mobileRef.current.open = false;
  }, [pathname]);

  return (
    <>
    <nav className="rail-nav desktop-sections" aria-label="Sections">
      {PRIMARY.map((item) => (
        <Link key={item.key} href={hrefFor(item, customerId, siteId)} aria-current={active === item.key ? "page" : undefined} className="rail-link">
          <span className="rail-icon">
            <Icon name={item.icon} size={21} />
          </span>
          <span className="rail-label">{item.label}</span>
        </Link>
      ))}

      {more.length ? (
        <details className="rail-more" ref={moreRef}>
          <summary className="rail-link" data-active={moreActive ? "true" : undefined} aria-label="More">
            <span className="rail-icon">
              <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="19" cy="12" r="1.6" />
              </svg>
            </span>
            <span className="rail-label">More</span>
          </summary>
          <div className="rail-more-menu">
            {more.map((item) => (
              <Link key={item.key} href={hrefFor(item, customerId, siteId)} aria-current={active === item.key ? "page" : undefined}>
                <Icon name={item.icon} size={17} />
                {item.label}
              </Link>
            ))}
          </div>
        </details>
      ) : null}
    </nav>
    <details className="mobile-sections" ref={mobileRef}>
      <summary><span>{TITLES[active] ?? "Workspace"}</span><span className="mobile-sections-label">Sections <span aria-hidden="true">⌄</span></span></summary>
      <nav aria-label="Mobile sections">
        {[...PRIMARY, ...more].map(item => <Link key={item.key} href={hrefFor(item, customerId, siteId)} aria-current={active === item.key ? "page" : undefined}>
          <Icon name={item.icon} size={18} /><span>{item.label}</span><span aria-hidden="true">{active === item.key ? "●" : "↗"}</span>
        </Link>)}
      </nav>
    </details>
    </>
  );
}

const TITLES: Record<string, string> = {
  feed: "Today",
  updates: "Market research",
  website: "Website",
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
