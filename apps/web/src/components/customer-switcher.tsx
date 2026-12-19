"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/** Which customer you are looking at, and a way to look at another one. */
export function CustomerSwitcher({ customers, operator }: { customers: { id: string; name: string }[]; operator: boolean }) {
  const pathname = usePathname();
  const ref = useRef<HTMLDetailsElement>(null);
  const current = pathname.match(/^\/c\/([^/]+)/)?.[1];
  const raw = pathname.match(/^\/c\/[^/]+\/([^/]+)/)?.[1] ?? "feed";
  // A section that exists per account is kept when the customer changes; anything site-scoped
  // (feed, website, pages) becomes the new customer's feed, which resolves its own site.
  const keep = ["feed", "website", "seo", "opportunities", "content", "jobs", "settings", "runs", "overview"].includes(raw) ? raw : "feed";
  const name = current === "all" ? "All customers" : customers.find((customer) => customer.id === current)?.name ?? "Choose a customer";

  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);

  if (!operator && customers.length <= 1) return <span className="switch-static">{name}</span>;
  return (
    <details className="switch" ref={ref}>
      <summary>
        <span className="switch-name">{name}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      <div className="switch-menu">
        {operator ? (
          <Link href={`/c/all/${keep}`} aria-current={current === "all" ? "true" : undefined}>
            All customers
          </Link>
        ) : null}
        {customers.map((customer) => (
          <Link key={customer.id} href={`/c/${customer.id}/${keep}`} aria-current={current === customer.id ? "true" : undefined}>
            {customer.name}
          </Link>
        ))}
      </div>
    </details>
  );
}
