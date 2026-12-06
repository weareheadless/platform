"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Icon } from "@/components/icon";

/** Website and Content belong to one site; the rest belong to the account. */
const SECTIONS = [
  { key: "website", label: "Website", icon: "website", site: true },
  { key: "cms", label: "Content", icon: "layers", site: true },
  { key: "content", label: "Posts", icon: "social", site: false },
  { key: "overview", label: "Today", icon: "inbox", site: false },
  { key: "settings", label: "Settings", icon: "gear", site: false },
];

/** The section a path is in, and the site it names (when it is a site screen). */
function sectionOf(pathname: string): { section: string; siteId: string | null } {
  const site = pathname.match(/^\/c\/[^/]+\/site\/([^/]+)(?:\/([^/]+))?/);
  if (site) return { section: site[2] ?? "website", siteId: site[1]! };
  const section = pathname.split("/")[3] ?? "";
  return { section: section === "opportunities" ? "website" : section, siteId: null };
}

/** The rail: every section one click away, same place on every screen. */
export function SectionNav({ fallbackCustomer, operator }: { fallbackCustomer: string; operator: boolean }) {
  const pathname = usePathname();
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const { section: active, siteId } = sectionOf(pathname);
  const items = operator ? [...SECTIONS, { key: "runs", label: "Activity", icon: "pulse", site: false }] : SECTIONS;
  const hrefFor = (item: { key: string; site: boolean }) => {
    if (item.site && siteId) return `/c/${customerId}/site/${siteId}${item.key === "cms" ? "/cms" : ""}`;
    return `/c/${customerId}/${item.key === "website" ? "opportunities" : item.key}`;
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

const TITLES: Record<string, string> = { website: "Website", cms: "Content", content: "Posts & emails", overview: "Today", settings: "Settings", runs: "Activity" };

/** The section's name in the top strip. */
export function SectionTitle() {
  const pathname = usePathname();
  return <span className="strip-section">{TITLES[sectionOf(pathname).section] ?? ""}</span>;
}
