"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import type { SwitcherSite } from "@/lib/sites";

type Group = { customerId: string; name: string; sites: SwitcherSite[] };

/**
 * The WH logo, and the sites behind it. A customer sees their own sites; the operator sees every
 * account's, grouped, with a search box. The site in the URL is marked, and "Create a new site"
 * opens the create form for the account being viewed.
 */
export function SiteSwitcher({ sites, operator, fallbackCustomer }: { sites: SwitcherSite[]; operator: boolean; fallbackCustomer: string }) {
  const pathname = usePathname();
  const ref = useRef<HTMLDetailsElement>(null);
  const [query, setQuery] = useState("");
  const match = pathname.match(/^\/c\/([^/]+)\/site\/([^/]+)/);
  const currentCustomerId = match?.[1] ?? fallbackCustomer;
  const currentSiteId = match?.[2];

  // A choice closes the popover; so does moving to another page.
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter((site) => `${site.name ?? ""} ${site.customer_name} ${site.url} ${site.domain ?? ""}`.toLowerCase().includes(q));
  }, [sites, query]);

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const site of filtered) {
      const group = map.get(site.customer_id) ?? { customerId: site.customer_id, name: site.customer_name, sites: [] };
      group.sites.push(site);
      map.set(site.customer_id, group);
    }
    return [...map.values()];
  }, [filtered]);

  return (
    <details className="site-switch" ref={ref}>
      <summary className="rail-brand" aria-label="Your sites">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/brand-mark.png" alt="" width="38" height="38" />
      </summary>
      <div className="pop site-switch-menu">
        <p className="pop-eyebrow">{operator ? "All sites" : "Your sites"}</p>
        {operator ? (
          <input
            className="chat-input site-search"
            type="search"
            placeholder="Search sites"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search sites"
          />
        ) : null}
        <div className="site-list">
          {groups.length === 0 ? <p className="muted small">No sites found.</p> : null}
          {groups.map((group) => (
            <div key={group.customerId} className="site-group">
              {operator ? <p className="site-group-name">{group.name}</p> : null}
              {group.sites.map((site) => (
                <Link key={site.id} href={`/c/${site.customer_id}/site/${site.id}`} className="site-item" aria-current={site.id === currentSiteId ? "true" : undefined}>
                  <span className="site-item-name">{site.name ?? site.id}</span>
                  <span className="site-item-meta">
                    {site.url.replace(/^https:\/\//, "")}
                    {site.domain ? ` · ${site.domain}` : ""}
                    {site.status !== "ready" ? ` · ${site.status}` : ""}
                  </span>
                </Link>
              ))}
            </div>
          ))}
        </div>
        {currentCustomerId !== "all" ? (
          <Link className="site-create" href={`/c/${currentCustomerId}/site/new`}>
            + Create a new site
          </Link>
        ) : null}
      </div>
    </details>
  );
}
