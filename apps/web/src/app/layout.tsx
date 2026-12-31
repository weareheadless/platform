import { ClerkProvider, UserButton } from "@clerk/nextjs";
import type { Metadata, Viewport } from "next";

import { SectionNav, WorkspaceSitesProvider } from "@/components/section-nav";
import { WorkspaceContext } from "@/components/workspace-context";
import { WorkspaceBehaviour } from "@/components/workspace-behaviour";
import { StudioShell } from "@/components/studio-shell";
import { readSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { listSitesForSwitcher } from "@/lib/sites";

import "./globals.css";
import "./workspace-system.css";

export const metadata: Metadata = {
  title: "weareheadless",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/favicon.svg", apple: "/brand/apple-icon.png" },
};

export const viewport: Viewport = { themeColor: "#0b0d12" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const session = await readSession();
  // The shell has customer links in it, so it is for a viewer the app has placed: the operator, or
  // a customer in their own company. A session without one is being set up and gets the bare page.
  const placed = session?.role === "operator" || Boolean(session?.customerId);
  const rows = placed
    ? (await (await db()).prepare("SELECT id, name FROM customers WHERE status != 'retired' ORDER BY name").all<{ id: string; name: string }>()).results
    : [];
  const visible = session?.role === "operator" ? rows : rows.filter((row) => row.id === session?.customerId);
  // The sites behind the WH logo: this account's, or every account's for the operator.
  const sites = placed && session ? await listSitesForSwitcher(await db(), session.role === "operator" ? null : session.customerId ?? null) : [];

  return (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/sign-in"
      appearance={{ variables: {
        colorPrimary: "#70eef4",
        colorPrimaryForeground: "#10151c",
        colorBackground: "#141820",
        colorForeground: "#eff1f5",
        colorMuted: "#1d2330",
        colorMutedForeground: "#adb5c3",
        colorInput: "#0e121a",
        colorInputForeground: "#eff1f5",
        colorBorder: "#465164",
        colorRing: "#70eef4",
        colorDanger: "#ffb1a9",
        colorSuccess: "#a8e4c4",
        colorModalBackdrop: "rgba(5, 8, 14, 0.72)",
        fontFamily: "StudioSans, sans-serif",
        fontFamilyButtons: "StudioSans, sans-serif",
        fontFamilyMono: "StudioMono, monospace",
        fontSize: "0.9375rem",
        borderRadius: "0.75rem",
      } }}>
    <html lang="en">
      <head><link rel="preload" href="/fonts/studio-sans.woff2" as="font" type="font/woff2" crossOrigin="anonymous" /></head>
      <body>
        <div className="bg-mesh" aria-hidden="true" />
        <div className="bg-grain" aria-hidden="true" />
        {placed && session ? (
          <WorkspaceSitesProvider sites={sites}>
          <div className="shell owner-workspace">
            <WorkspaceBehaviour />
            <a href="#workspace-main" className="skip-workspace">Skip to workspace</a>
            <StudioShell>
              <WorkspaceContext customers={visible} sites={sites} operator={session.role === "operator"} fallbackCustomer={session.customerId ?? "all"} />
              <SectionNav fallbackCustomer={session.customerId ?? "all"} operator={session.role === "operator"} />
              <div className="rail-foot">
                {session.role === "operator" ? (
                  <form action="/api/logout" method="post" className="signout">
                    <button type="submit" title="Sign out" aria-label="Sign out">⏻</button>
                  </form>
                ) : (
                  <UserButton appearance={{ elements: {
                    userButtonTrigger: { width: "44px", height: "44px" },
                    avatarBox: { width: "32px", height: "32px" },
                  } }} />
                )}
              </div>
            </StudioShell>
            <div className="stage">
              <main id="workspace-main" tabIndex={-1}>{children}</main>
            </div>
          </div>
          </WorkspaceSitesProvider>
        ) : (
          <main className="bare">{children}</main>
        )}
      </body>
    </html>
    </ClerkProvider>
  );
}
