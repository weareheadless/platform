"use client";

/**
 * The owner workspace's six destinations, as real routes: a sticky rail on desktop and a bottom tab
 * bar on phones. The section rules are the rail's own (`section-nav`), so a destination, its scope
 * and the site it carries cannot disagree between the two. The operator also gets Activity.
 *
 * A site in scope travels with every link: from a site screen, and from Marketing's own
 * `?siteId=` / `?marketingSite=` scope, so Today opens on the website the owner was looking at.
 */
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { DESTINATIONS, Glyph } from "@/components/owner-preview/Shell";
import { ACTIVITY, PRIMARY, hrefFor, primaryOf, sectionOf, type SectionItem } from "@/components/section-nav";

const ICON: Record<string, string> = {
  feed: DESTINATIONS[0]!.icon,
  ...Object.fromEntries(DESTINATIONS.slice(1).map((d) => [d.route, d.icon])),
  runs: "M3 12h4l3-8 4 16 3-8h4",
};

/** Today lives on /feed; a site in scope is named there so the page and Marketing agree on it. */
function destinationHref(item: SectionItem, customerId: string, siteId: string | null, fromSiteScreen: boolean): string {
  if (item.key === "feed" && siteId && !fromSiteScreen) return `/c/${customerId}/feed?siteId=${encodeURIComponent(siteId)}`;
  return hrefFor(item, customerId, siteId);
}

export function OwnerNav({ customerId, operator }: { customerId: string; operator: boolean }) {
  const pathname = usePathname();
  const query = useSearchParams();
  const { section, siteId: pathSite } = sectionOf(pathname);
  const siteId = pathSite ?? query.get("siteId") ?? query.get("marketingSite");
  const active = primaryOf(section);
  const items: SectionItem[] = operator ? [...PRIMARY, ACTIVITY] : PRIMARY;
  return (
    <nav className="ow-nav" aria-label="Workspace" data-count={items.length}>
      <ul>
        {items.map((item) => (
          <li key={item.key}>
            <Link
              href={destinationHref(item, customerId, siteId, Boolean(pathSite))}
              className="ow-nav-item"
              aria-current={active === item.key ? "page" : undefined}
            >
              <Glyph d={ICON[item.key] ?? ICON.feed!} />
              <span>{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
