"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const SECTIONS = [
  { path: "overview", label: "Today" },
  { path: "content", label: "Posts & emails" },
  { path: "opportunities", label: "Website" },
  { path: "settings", label: "Settings" },
];

export function SectionNav({ customerId }: { customerId: string }) {
  const pathname = usePathname();
  const active = pathname.split("/")[3] ?? "overview";
  return (
    <nav className="sections" aria-label="Sections">
      {SECTIONS.map((section) => (
        <Link key={section.path} href={`/c/${customerId}/${section.path}`} aria-current={active === section.path ? "page" : undefined}>
          {section.label}
        </Link>
      ))}
      <Link className="sections-quiet" href={`/c/${customerId}/runs`} aria-current={active === "runs" ? "page" : undefined}>
        Activity
      </Link>
    </nav>
  );
}
