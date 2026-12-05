import { ClerkProvider, UserButton } from "@clerk/nextjs";
import type { Metadata } from "next";
import Link from "next/link";

import { CustomerSwitcher } from "@/components/customer-switcher";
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
  const rows = session
    ? (await (await db()).prepare("SELECT id, name FROM customers WHERE status != 'retired' ORDER BY name").all<{ id: string; name: string }>()).results
    : [];
  const visible = session?.role === "operator" ? rows : rows.filter((row) => row.id === session?.customerId);

  return (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/sign-in">
    <html lang="en">
      <body>
        <div className="glow" aria-hidden="true" />
        {session ? (
          <header className="topbar">
            <Link className="brand" href="/" aria-label="weareheadless home">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/favicon.svg" alt="" width="32" height="32" />
              <span>
                weare<b>headless</b>
              </span>
            </Link>
            <CustomerSwitcher customers={visible} operator={session.role === "operator"} />
            {session.role === "operator" ? (
              <form action="/api/logout" method="post" className="signout">
                <button type="submit">Sign out</button>
              </form>
            ) : (
              <div className="signout">
                <UserButton />
              </div>
            )}
          </header>
        ) : null}
        <main>{children}</main>
      </body>
    </html>
    </ClerkProvider>
  );
}
