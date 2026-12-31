"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import type { SwitcherSite } from "@/lib/sites";

/** A site's address without the scheme: what the owner recognises it by. */
function siteHost(site: SwitcherSite): string {
  return site.domain ?? site.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/**
 * The selector's second line: the site in scope by its address, never a repeat of the business
 * name (a site is often named after its business), or "All websites" when no site is in scope.
 */
export function scopeLine(business: string, site: SwitcherSite | undefined): string {
  if (!site) return "All websites";
  const host = siteHost(site);
  if (host && host.toLowerCase() !== business.toLowerCase()) return host;
  return site.name && site.name.toLowerCase() !== business.toLowerCase() ? site.name : "Website";
}

type ContextProps = {
  customers: { id: string; name: string }[];
  sites: SwitcherSite[];
  operator: boolean;
  fallbackCustomer: string;
};

/**
 * Business and site selection belong together; a site ID never survives a business change.
 * The site in scope is the one the path names, else Marketing's own `?siteId=` / `?marketingSite=`
 * scope, the same rule the section links follow, so the selector and the screen agree.
 */
export function WorkspaceContext(props: ContextProps) {
  // Reading the query suspends a static render; until it resolves the selector shows the path's site.
  return (
    <Suspense fallback={<ContextSelector {...props} query={null} />}>
      <ScopedContextSelector {...props} />
    </Suspense>
  );
}

function ScopedContextSelector(props: ContextProps) {
  const query = useSearchParams();
  return <ContextSelector {...props} query={query} />;
}

function ContextSelector({ customers, sites, operator, fallbackCustomer, query }: ContextProps & { query: URLSearchParams | null }) {
  const pathname = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);
  const [search, setSearch] = useState("");
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const siteId = pathname.match(/\/site\/([^/]+)/)?.[1] ?? query?.get("siteId") ?? query?.get("marketingSite") ?? undefined;
  const customer = customers.find(row => row.id === customerId);
  // A site belongs to one business: /c/A/site/B is not a page, so the header and the current
  // marker must not combine two customers into a context that does not exist.
  const site = sites.find(row => row.id === siteId && row.customer_id === customerId);
  const businessName = customerId === "all" ? "All customers" : customer?.name ?? "Choose business";
  const scope = scopeLine(businessName, site);
  const section = pathname.split("/")[3] ?? "feed";
  const keep = ["feed", "website", "seo", "analytics", "content", "jobs", "settings", "runs", "overview", "autopilot", "cms"].includes(section) ? section : "feed";
  const q = search.trim().toLowerCase();
  const groups = customers.map(business => ({
    ...business,
    sites: sites.filter(row => row.customer_id === business.id &&
      (!q || `${business.name} ${row.name ?? ""} ${row.domain ?? ""} ${row.url}`.toLowerCase().includes(q))),
  })).filter(business => !q || business.name.toLowerCase().includes(q) || business.sites.length);

  useEffect(() => {
    if (menu.current) menu.current.open = false;
    // The filter belongs to the page you are on: a navigation is an external event, and this is
    // the point where this component hears about it. There is no render-time equivalent that
    // would not re-run on every unrelated render.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting a local filter on navigation
    setSearch("");
  }, [pathname]);

  return (
    <details className="workspace-context" ref={menu}>
      <summary
        // The shared character's logo-click handler assumes an anchor and cancels its default.
        // Preserve this disclosure's native toggle; the character still starts on its own.
        onClickCapture={event => event.stopPropagation()}
        aria-label={`Switch business or site. ${businessName}, ${scope}`}>
        <Image src="/brand/brand-mark.png" alt="" width={32} height={32} />
        <span className="context-label"><strong>{businessName}</strong>
          <small>{scope}</small></span>
        <span aria-hidden="true" className="context-chevron">⌄</span>
      </summary>
      <div className="context-menu">
        <label className="context-search">Find a business or site
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by name or address" />
        </label>
        <div className="context-results">
          {operator && !q ? <Link href={`/c/all/${keep}`} aria-current={customerId === "all" ? "page" : undefined}>All customers <span>Operator workspace</span></Link> : null}
          {!groups.length ? <div className="context-empty"><p>No matching businesses or sites.</p><button type="button" onClick={() => setSearch("")}>Clear search</button></div> : null}
          {groups.map(business => <div className="context-group" key={business.id}>
            <Link href={`/c/${business.id}/${keep}`} className="context-business" aria-current={customerId === business.id && !siteId ? "page" : undefined}>
              {business.name}<span>Business workspace</span>
            </Link>
            {business.sites.map(row => <Link className="context-site" key={row.id} href={`/c/${business.id}/site/${row.id}`} aria-current={customerId === business.id && siteId === row.id ? "page" : undefined}>
              <strong>{row.name ?? row.domain ?? "Website"}</strong>
              <span>{row.domain ?? row.url.replace(/^https?:\/\//, "")}{row.status !== "ready" ? ` · ${row.status}` : ""}</span>
            </Link>)}
          </div>)}
        </div>
        {customerId !== "all" ? <Link className="context-create" href={`/c/${customerId}/site/new`}>Create a new site <span aria-hidden="true">＋</span></Link> : null}
        {customerId !== "all" ? <Link className="context-create" href={`/c/${customerId}/site/connect`}>Connect a Wix site <span aria-hidden="true">↗</span></Link> : null}
      </div>
    </details>
  );
}
