import { ClerkProvider, UserButton } from "@clerk/nextjs";
import type { Metadata } from "next";
import Link from "next/link";

import { CustomerSwitcher } from "@/components/customer-switcher";
import { SectionNav, SectionTitle } from "@/components/section-nav";
import { readSession } from "@/lib/auth";
import { db } from "@/lib/db";

import "./globals.css";

export const metadata: Metadata = {
  title: "weareheadless",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/favicon.svg", apple: "/brand/apple-icon.png" },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await readSession();
  // The shell has customer links in it, so it is for a viewer the app has placed: the operator, or
  // a customer in their own company. A session without one is being set up and gets the bare page.
  const placed = session?.role === "operator" || Boolean(session?.customerId);
  const rows = placed
    ? (await (await db()).prepare("SELECT id, name FROM customers WHERE status != 'retired' ORDER BY name").all<{ id: string; name: string }>()).results
    : [];
  const visible = session?.role === "operator" ? rows : rows.filter((row) => row.id === session?.customerId);

  return (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/sign-in">
    <html lang="en">
      <body>
        <div className="bg-mesh" aria-hidden="true" />
        <div className="bg-grain" aria-hidden="true" />
        {placed && session ? (
          <div className="shell">
            <aside className="rail">
              <Link className="rail-brand" href="/" aria-label="weareheadless home">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand/favicon.svg" alt="" width="30" height="30" />
              </Link>
              <SectionNav fallbackCustomer={session.customerId ?? "all"} operator={session.role === "operator"} />
              <div className="rail-foot">
                {session.role === "operator" ? (
                  <form action="/api/logout" method="post" className="signout">
                    <button type="submit" title="Sign out">⏻</button>
                  </form>
                ) : (
                  <UserButton />
                )}
              </div>
            </aside>
            <div className="stage">
              <header className="strip">
                <CustomerSwitcher customers={visible} operator={session.role === "operator"} />
                <span className="strip-sep" aria-hidden="true">/</span>
                <SectionTitle />
              </header>
              <main>{children}</main>
            </div>
          </div>
        ) : (
          <main className="bare">{children}</main>
        )}
      </body>
    </html>
    </ClerkProvider>
  );
}
