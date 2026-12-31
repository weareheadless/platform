import Link from "next/link";
import type { SwitcherSite } from "@/lib/sites";

/** Start the chosen workspace cleanly: no action receipts or filters from another website. */
export function SiteChoice({ customerId, section, sites }: {
  customerId: string;
  section: "feed" | "leads" | "website" | "updates" | "cms" | "settings" | "autopilot" | "seo";
  sites: SwitcherSite[];
}) {
  const title = { feed: "Today", leads: "Leads", website: "Website", updates: "Updates", cms: "Pages", settings: null, autopilot: "Automation history", seo: "SEO" }[section];
  return <>
    {title && <header className="head"><h1>{title}</h1></header>}
    <section className="block">
      <header className="block-head"><h2>Choose a website</h2></header>
      <ul className="attention">
        {sites.map(site => (
          <li key={site.id}>
            <Link href={`/c/${encodeURIComponent(customerId)}/${section}?siteId=${encodeURIComponent(site.id)}`}>
              <span className="attention-text">{site.domain || site.url || site.name || site.id}</span>
              {site.status !== "ready" && <span className="meta">Not ready yet</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  </>;
}
