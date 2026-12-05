import Link from "next/link";

const TABS = [
  { path: "overview", label: "Home" },
  { path: "content", label: "Content" },
  { path: "opportunities", label: "Website" },
  { path: "runs", label: "Activity log" },
  { path: "settings", label: "Settings" },
];

/** The same screens for every scope: one customer, or every customer for the operator. */
export default async function CustomerLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  return (
    <>
      <nav className="tabs" aria-label="Sections">
        {TABS.map((tab) => (
          <Link key={tab.path} href={`/c/${customerId}/${tab.path}`}>
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
}
