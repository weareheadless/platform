"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Icon } from "@/components/icon";

const SECTIONS = [
  { path: "opportunities", label: "Website", icon: "website" },
  { path: "cms", label: "Content", icon: "layers" },
  { path: "content", label: "Posts", icon: "social" },
  { path: "overview", label: "Today", icon: "inbox" },
  { path: "settings", label: "Settings", icon: "gear" },
];

/** The rail: every section one click away, same place on every screen. */
export function SectionNav({ fallbackCustomer, operator }: { fallbackCustomer: string; operator: boolean }) {
  const pathname = usePathname();
  const customerId = pathname.match(/^\/c\/([^/]+)/)?.[1] ?? fallbackCustomer;
  const active = pathname.split("/")[3] ?? "";
  const items = operator ? [...SECTIONS, { path: "runs", label: "Activity", icon: "pulse" }] : SECTIONS;
  return (
    <nav className="rail-nav" aria-label="Sections">
      {items.map((section) => (
        <Link key={section.path} href={`/c/${customerId}/${section.path}`} aria-current={active === section.path ? "page" : undefined} className="rail-link">
          <span className="rail-icon">
            <Icon name={section.icon} size={20} />
          </span>
          <span className="rail-label">{section.label}</span>
        </Link>
      ))}
    </nav>
  );
}

const TITLES: Record<string, string> = { opportunities: "Website", cms: "Content", content: "Posts & emails", overview: "Today", settings: "Settings", runs: "Activity" };

/** The section's name in the top strip. */
export function SectionTitle() {
  const pathname = usePathname();
  const section = pathname.split("/")[3] ?? "";
  return <span className="strip-section">{TITLES[section] ?? ""}</span>;
}
