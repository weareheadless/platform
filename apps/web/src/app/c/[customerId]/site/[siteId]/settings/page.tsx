/**
 * Site settings: connect the platform's Google service account to this site's Search Console
 * and GA4 properties. Owner screen; the platform service account email comes from the dashboard
 * var GOOGLE_SERVICE_ACCOUNT_EMAIL. Checking calls CrawlSEO and records the result on the
 * provisioning row `google:<siteId>`.
 */
import Link from "next/link";
import { notFound } from "next/navigation";

import { checkGoogleAction, saveMailForwardingAction } from "@/app/c/[customerId]/site/[siteId]/settings/actions";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { readSiteMailForwarding } from "@/lib/site-mail-forwarding";
import { readSiteForCustomer } from "@/lib/sites";
import { readSiteGoogleCheck, readTenantProvisioning, googleStep, type GooglePropertyResult } from "@/lib/tenant-provisioning";
import "@/components/setup-workspace.css";

const STATE_LABEL: Record<string, string> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
  blocked: "Blocked",
};

function PropertyResult({ label, result }: { label: string; result: GooglePropertyResult | null | undefined }) {
  if (!result) return null;
  return (
    <div className="setting" data-off={result.status === "granted" ? undefined : "true"}>
      <div className="setting-head">
        <div>
          <h3>{label}</h3>
          <p>{result.status === "granted" ? "The service account can read this property." : result.reason ?? "Refused."}</p>
        </div>
        <span className="pill" data-tone={result.status === "granted" ? "good" : "calm"}>
          {result.status === "granted" ? "Granted" : "Refused"}
        </span>
      </div>
    </div>
  );
}

export default async function SiteSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; siteId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { customerId, siteId } = await params;
  const { error } = await searchParams;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const serviceAccount = (await setting("GOOGLE_SERVICE_ACCOUNT_EMAIL"))?.trim() || null;
  const { result } = await readSiteGoogleCheck(database, customerId, siteId);
  const mail = await readSiteMailForwarding(database, customerId, siteId);
  const mailStatus =
    mail.status === "active"
      ? { label: "Active", tone: "good" as const }
      : mail.status === "pending"
        ? { label: "Waiting for confirmation", tone: "act" as const }
        : mail.status === "error"
          ? { label: "Needs attention", tone: "bad" as const }
          : { label: "Not set", tone: undefined };
  const defaultAddress = mail.domain ? `hello@${mail.domain}` : null;
  const extraAddresses = mail.addresses.filter((address) => address !== defaultAddress).join(", ");
  const steps = await readTenantProvisioning(database, customerId);
  const siteSteps = steps.filter((step) => step.step === `crawlseo_site:${siteId}` || step.step === googleStep(siteId));

  return (
    <>
      <section className="hero hero-small">
        <h1 className="display-sm">Site settings</h1>
        <p className="lede">Email forwarding, Search Console and Analytics for {site.name ?? site.url}.</p>
      </section>

      <section className="block" id="mail-forwarding">
        <header className="block-head">
          <h2>Site email forwarding</h2>
          <p>Forward mail sent to your site&apos;s domain to your own inbox through Cloudflare Email Routing.</p>
        </header>
        {mail.error ? <p className="heads-up" role="alert">{mail.error}</p> : null}
        <div className="setting" data-off={mail.status === "active" ? undefined : "true"}>
          <div className="setting-head">
            <div>
              <h3>{defaultAddress ?? "Forwarding"}</h3>
              <p>
                {mail.status === "active"
                  ? `Forwarding ${mail.addresses.join(", ")} to ${mail.forwardTo}.`
                  : mail.status === "pending"
                    ? `Waiting for ${mail.waitingFor ?? mail.forwardTo} to confirm. Cloudflare sent a verification email there; reload after confirming and the forwarding rules switch automatically.`
                    : mail.status === "error"
                      ? "Forwarding is not active yet."
                      : "No forwarding address is set for this site."}
              </p>
            </div>
          </div>
          <span className="pill" data-tone={mailStatus.tone}>{mailStatus.label}</span>
        </div>
        {mail.domain ? (
          <form action={saveMailForwardingAction.bind(null, customerId, siteId)} className="workspaceDomainForm">
            <label className="workspaceDomainLabel">
              <span>Forward to</span>
              <input
                type="email"
                name="forwardTo"
                defaultValue={mail.forwardTo ?? ""}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />
            </label>
            <label className="workspaceDomainLabel">
              <span>Other addresses to forward (optional)</span>
              <input
                name="extraAddresses"
                defaultValue={extraAddresses}
                placeholder={defaultAddress ? `e.g. info@${mail.domain}, sales@${mail.domain}` : ""}
                autoComplete="off"
              />
            </label>
            <p className="muted small">
              {defaultAddress ? `${defaultAddress} is always included. ` : ""}Separate other addresses with commas. Your domain&apos;s Cloudflare Email Routing must already be enabled.
            </p>
            <button className="btn" type="submit">
              Save forwarding
            </button>
          </form>
        ) : (
          <p className="empty">Connect a domain to this site before setting up email forwarding.</p>
        )}
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Google Search Console and Analytics</h2>
          <p>Let the platform read your search and traffic numbers for this site.</p>
        </header>
        {error ? <p className="heads-up" role="alert">{error}</p> : null}
        <p>
          Add the platform service account as a user on your properties, then check the connection here.
        </p>
        {serviceAccount ? (
          <p>
            Service account email: <code>{serviceAccount}</code>
          </p>
        ) : (
          <p className="heads-up">The platform service account is not configured yet. Ask the weareheadless team.</p>
        )}
        <ol>
          <li>In Google Search Console, open your property&apos;s Settings → Users and permissions, add the service account as a <strong>Restricted</strong> user.</li>
          <li>In Google Analytics, open Admin → Property access management, add the service account as a <strong>Viewer</strong> of your property.</li>
          <li>Paste the property identifiers below and press Check.</li>
        </ol>
        <form action={checkGoogleAction.bind(null, customerId, siteId)} className="workspaceDomainForm">
          <label className="workspaceDomainLabel">
            <span>Search Console property</span>
            <input name="gscProperty" placeholder="sc-domain:example.com or https://www.example.com/" autoComplete="off" />
          </label>
          <label className="workspaceDomainLabel">
            <span>GA4 property id</span>
            <input name="ga4Property" placeholder="123456789" autoComplete="off" inputMode="numeric" />
          </label>
          <button className="btn" type="submit">
            Check connection
          </button>
        </form>
        {result ? (
          <div className="settings-list" role="status">
            {result.error ? <p className="heads-up" role="alert">{result.error}</p> : null}
            <PropertyResult label="Search Console" result={result.gsc} />
            <PropertyResult label="GA4" result={result.ga4} />
          </div>
        ) : (
          <p className="empty">Not checked yet.</p>
        )}
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Setup</h2>
          <p>What the platform has recorded for this site.</p>
        </header>
        {siteSteps.length ? (
          <div className="settings-list">
            {siteSteps.map((step) => (
              <div key={step.step} className="setting" data-off={step.state === "done" ? undefined : "true"}>
                <div className="setting-head">
                  <div>
                    <h3>{step.step.startsWith("google:") ? "Google connection" : "SEO site"}</h3>
                    {step.lastError ? <p>{step.lastError}</p> : null}
                  </div>
                  <span className="pill" data-tone={step.state === "done" ? "good" : step.state === "failed" || step.state === "blocked" ? "calm" : undefined}>
                    {STATE_LABEL[step.state] ?? step.state}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty">No provisioning steps are recorded yet.</p>
        )}
        <p className="muted small">
          <Link href={`/c/${customerId}/settings?siteId=${encodeURIComponent(site.id)}`}>All account settings</Link>
        </p>
      </section>
    </>
  );
}
