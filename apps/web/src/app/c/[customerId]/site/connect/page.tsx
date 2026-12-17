import Link from "next/link";

import { connectWixAction } from "@/app/c/[customerId]/site/connect/actions";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";

/**
 * Connect a Wix Headless site.
 *
 * The owner already has a site; this is not a rebuild. The two values are the project's own
 * headless client, generated in Wix's Headless Settings (or `wix env pull`), because that is the
 * documented way a backend acts on a headless project as itself.
 */
const ERRORS: Record<string, string> = {
  url: "That doesn't look like a website address. Use the site's own address, such as https://www.example.com.",
  missing: "Both the client ID and the client secret are needed.",
  credentials: "Wix didn't accept those credentials. Check they belong to this project's headless client and that the client is enabled.",
  unreachable: "The credentials work, but the site at that address didn't answer. Check the address is the live site.",
  already: "This site is already connected to your account.",
  taken: "That Wix project is already connected to another account.",
  config: "One of the extra identifiers is not allowed. Only non-secret identifiers belong there (public key, form ids); never a secret, token or private key.",
};

export default async function ConnectSitePage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { customerId } = await params;
  const { error } = await searchParams;
  await requireAccess(customerId);
  const existing = await readSite(await db(), customerId);

  return (
    <>
      <header className="head">
        <h1>Connect your Wix site</h1>
        <p className="meta">Keep the site you have. We work on it where it is.</p>
      </header>

      {error ? (
        <p className="heads-up" role="alert">
          {ERRORS[error] ?? "That didn't work. Try again."}
        </p>
      ) : null}

      {existing ? (
        <section className="panel">
          <h2 className="panel-title">This account already has a site</h2>
          <p>
            <Link href={`/c/${customerId}/site/${existing.id}/edit`}>{existing.name ?? existing.url}</Link> is the site this account works on.
            Connect a Wix site from an account that has none, or disconnect the current one in settings first.
          </p>
        </section>
      ) : (
        <section className="panel">
          <form action={connectWixAction.bind(null, customerId)} className="workspaceDomainForm">
            <label className="workspaceDomainLabel">
              <span>Your site address</span>
              <input name="url" placeholder="https://www.example.com" autoComplete="url" required />
            </label>
            <label className="workspaceDomainLabel">
              <span>Wix client ID</span>
              <input name="clientId" placeholder="The headless client's ID" autoComplete="off" required />
            </label>
            <label className="workspaceDomainLabel">
              <span>Wix client secret</span>
              <input name="clientSecret" type="password" placeholder="The secret generated for that client" autoComplete="off" required />
            </label>
            <label className="workspaceDomainLabel">
              <span>Wix site ID (optional)</span>
              <input name="wixSiteId" placeholder="The project's metaSiteId" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Wix public key (optional)</span>
              <input name="publicKey" placeholder="Non-secret identifier for the site's app" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Wix instance ID (optional)</span>
              <input name="instanceId" placeholder="App instance id" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Contact form ID (optional)</span>
              <input name="contactFormId" placeholder="Form id for contact submissions" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Cloud provider (optional)</span>
              <input name="cloudProvider" placeholder="e.g. wix" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>CMS source (optional)</span>
              <input name="cmsSource" placeholder="e.g. wix" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Page switch (optional)</span>
              <input name="pageSwitch" placeholder="true or false" autoComplete="off" />
            </label>
            <label className="workspaceDomainLabel">
              <span>Repository branch (optional)</span>
              <input name="branch" placeholder="main" autoComplete="off" />
            </label>
            <button className="btn" type="submit">
              Connect the site
            </button>
          </form>

          <h2 className="panel-title">Where the two values come from</h2>
          <p className="muted">
            In your Wix project: <strong>Settings → Development &amp; integrations → Headless Settings</strong>. Use the project&apos;s headless
            client (its client ID is the <code>appId</code> in your <code>wix.config.json</code>), generate a client secret, and paste both here.
            With the Wix CLI, <code>wix env pull</code> gives the same two values as <code>WIX_CLIENT_ID</code> and <code>WIX_CLIENT_SECRET</code>.
          </p>
          <p className="muted">
            We store the secret sealed, use it only to read and change your content, and never show it again. Disconnecting in settings deletes it.
          </p>

          <h2 className="panel-title">What we can change on a headless site</h2>
          <p className="muted">
            Your site&apos;s content lives in Wix. CMS items can be created, changed and published here, and a change is live as soon as it is
            written. Your pages&apos; own text and layout are built from your site&apos;s code, and blog posts are read-only for now, so those stay a
            release of your site rather than an edit here. We will say so plainly instead of pretending otherwise.
          </p>
        </section>
      )}
    </>
  );
}
