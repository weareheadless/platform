"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Icon } from "@/components/icon";

/**
 * The rail. Feed is the home: one stream of everything happening. Website is where the owner
 * changes the site; Pages is the content they write (pages, photos, products); Posts is what
 * we made for them (social, articles, the newsletter). Website, Pages and Feed belong to one
 * site; Posts and Settings belong to the account.
 */
const SECTIONS = [
  { key: "feed", label: "Feed", icon: "inbox", site: true },
  { key: "website", label: "Website", icon: "website", site: true },
  { key: "pages", label: "Pages", icon: "layers", site: true },
  { key: "content", label: "Posts", icon: "social", site: false },
  { key: "settings", label: "Settings", icon: "gear", site: false },
];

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
  if (section === "opportunities") return { section: "website", siteId: null };
  return { section, siteId: null };
}

/** The rail: every section one click away, same place on every screen. */
export function SectionNav({ fallbackCustomer, operator }: { fallbackCustomer: string; operator: boolean }) {
  const pathname = usePathname();
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const { section: active, siteId } = sectionOf(pathname);
  const items = operator ? [...SECTIONS, { key: "runs", label: "Activity", icon: "pulse", site: false }] : SECTIONS;
  const hrefFor = (item: { key: string; site: boolean }) => {
    if (!item.site) return `/c/${customerId}/${item.key}`;
    // A site screen keeps its site; otherwise the account resolver finds the newest one.
    if (item.key === "feed") return siteId ? `/c/${customerId}/site/${siteId}` : `/c/${customerId}/feed`;
    if (siteId) return `/c/${customerId}/site/${siteId}/${item.key === "pages" ? "cms" : "edit"}`;
    return `/c/${customerId}/${item.key === "pages" ? "cms" : "opportunities"}`;
  };
  return (
    <nav className="rail-nav" aria-label="Sections">
      {items.map((item) => (
        <Link key={item.key} href={hrefFor(item)} aria-current={active === item.key ? "page" : undefined} className="rail-link">
          <span className="rail-icon">
            <Icon name={item.icon} size={20} />
          </span>
          <span className="rail-label">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

const TITLES: Record<string, string> = { feed: "Feed", website: "Website", pages: "Pages", content: "Posts", overview: "Today", settings: "Settings", runs: "Activity" };

/** The section's name in the top strip. */
export function SectionTitle() {
  const pathname = usePathname();
  return <span className="strip-section">{TITLES[sectionOf(pathname).section] ?? ""}</span>;
}
