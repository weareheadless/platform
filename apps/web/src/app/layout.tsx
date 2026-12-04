import type { Metadata } from "next";
import Link from "next/link";

import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/session";

import "./globals.css";

export const metadata: Metadata = {
  title: "weareheadless platform",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession().catch(() => null);
  const customers = session
    ? (await db()).prepare("SELECT id, name FROM customers WHERE status != 'retired' ORDER BY name")
    : null;
  const rows = customers ? (await customers.all<{ id: string; name: string }>()).results : [];

  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link className="brand" href="/">
            weareheadless
          </Link>
          {session ? (
            <>
              <nav className="switcher" aria-label="Customer">
                {session.role === "operator" ? <Link href="/c/all">All customers</Link> : null}
                {rows.map((row) => (
                  <Link key={row.id} href={`/c/${row.id}/overview`}>
                    {row.name}
                  </Link>
                ))}
              </nav>
              <form action="/api/logout" method="post">
                <button type="submit" className="link">
                  Sign out
                </button>
              </form>
            </>
          ) : null}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}

export { SESSION_COOKIE };
