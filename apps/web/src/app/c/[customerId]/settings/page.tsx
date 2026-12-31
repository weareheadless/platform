import { saveBrandscriptAction, saveBusinessProfileAction } from "@/app/c/[customerId]/settings/actions";
import { Icon } from "@/components/icon";
import { RecordCta } from "@/components/record-cta";
import { SiteChoice } from "@/components/site-choice";
import { readCustomerIdentity, requireAccess } from "@/lib/auth";
import { MarketingOwnerSettings } from "@/components/marketing-owner-settings";
import { clerkMemberships, currentMarketingOwner, mayDesignateMarketingOwner, type OrganizationMember } from "@/lib/marketing-owner";
import { crawlseoConfigured, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { crawlseoSiteRef } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { readDraftBrandscript } from "@/lib/owner-context";
import { LANES, friendlySchedule } from "@/lib/plain";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { listSitesForSwitcher } from "@/lib/sites";
import type { ProvisioningRow } from "@/lib/tenant-provisioning";
import "@/components/setup-workspace.css";
import "@/components/owner-preview/spaces.css";
import { BrandscriptForm } from "@/components/brandscript-form";
import { ProfileForm } from "@/components/profile-form";

function field(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ") || null;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

type GoogleProperty = { status: "granted" | "refused"; reason?: string } | null | undefined;

/**
 * The owner's last Google access check for a site, read from its `google:<siteId>` provisioning
 * row. It records whether the service account could read each property when it was checked; it is
 * not a sync, and the Analytics coverage section states which days each source holds.
 */
function googleRecord(row: { state: string; detail: string | null; lastError: string | null; updatedAt: string } | undefined) {
  if (!row) return null;
  let parsed: { gsc?: GoogleProperty; ga4?: GoogleProperty; error?: string | null } = {};
  if (row.detail) {
    try {
      const value = JSON.parse(row.detail) as typeof parsed;
      if (value && typeof value === "object") parsed = value;
    } catch {
      // A malformed detail leaves only the plain reason.
    }
  }
  return { gsc: parsed.gsc ?? null, ga4: parsed.ga4 ?? null, error: parsed.error ?? row.lastError, checkedAt: row.updatedAt, state: row.state };
}

function propertyState(property: GoogleProperty, checked: boolean): { label: string; tone: string; note: string } {
  if (!checked) return { label: "Not checked", tone: "muted", note: "No access check has been recorded for this site." };
  if (!property) return { label: "Not connected", tone: "muted", note: "No property was entered in the last check." };
  if (property.status === "granted") return { label: "Connected", tone: "ok", note: "The service account could read this property when it was last checked." };
  return { label: "Refused", tone: "bad", note: property.reason ?? "Google refused access when it was last checked." };
}

const checkedDay = (iso: string): string =>
  Number.isNaN(Date.parse(iso)) ? iso : new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function SettingsPage({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customerId } = await params;
  const query = await searchParams;
  const marketingOwnerResult = query?.marketingOwner;
  const session = await requireAccess(customerId);
  if (customerId === "all") {
    return (
      <>
        <section className="hero hero-small">
          <h1 className="display-sm">Settings</h1>
        </section>
        <p className="empty big">Choose a customer at the top to see their settings.</p>
      </>
    );
  }

  const database = await db();
  const bindings = session.role === "operator"
    ? (await database.prepare(
        `SELECT system, value, note FROM bindings
          WHERE customer_id = ?1 AND system NOT IN ('crawlseo_site', 'wix_site')
          ORDER BY system, value`,
      ).bind(customerId).all<{ system: string; value: string; note: string | null }>()).results
    : [];
  const configs = (
    await database
      .prepare("SELECT lane_id AS lane, enabled, schedule_text AS scheduleText FROM lane_configs WHERE customer_id = ?1")
      .bind(customerId)
      .all<{ lane: string; enabled: number; scheduleText: string | null }>()
  ).results;

  // The owner's own record is the one we write and the one the tools are given; the SEO copy is
  // only a fallback for an account that has not been through the intake.
  const profile = await readProfile(database, customerId);
  const gaps = recordGaps(profile);
  // A brandscript only exists on the profile once the owner accepts it; until then Settings shows
  // CrawlSEO's draft from the working knowledge document, clearly marked as not yet the owner's.
  const draftBrandscript = profile && !profile.brandscript ? await readDraftBrandscript(database, profile) : null;
  const brandscript = profile?.brandscript ?? null;
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), query?.siteId);
  const siteRowId = selection.ok ? selection.siteId : null;
  const seoStep = siteRowId ? `crawlseo_site:${siteRowId}` : null;
  const googleStep = siteRowId ? `google:${siteRowId}` : null;
  // Read only account steps and exact steps for the chosen website, not sibling setup history.
  const provisioning = (await database.prepare(
    `SELECT step, state, last_error AS lastError, detail, updated_at AS updatedAt
       FROM tenant_provisioning WHERE customer_id = ?1
        AND (step IN ('crawlseo_project', 'workspace', ?2, ?3, ?4, ?5, ?6)
          OR substr(step, 1, length('site_deleted:')) = 'site_deleted:')
       ORDER BY CASE step WHEN 'crawlseo_project' THEN 0 WHEN ?2 THEN 1 ELSE 2 END, step`,
  ).bind(
    customerId, seoStep, googleStep,
    siteRowId ? `site_repo:${siteRowId}` : null,
    siteRowId ? `workspace:${siteRowId}` : null,
    siteRowId ? `mail_forward:${siteRowId}` : null,
  ).all<Pick<ProvisioningRow, "step" | "state" | "lastError" | "detail" | "updatedAt">>()).results;
  // readCrawlseoRefs().site() may resolve to the project default. Require this website's own
  // completed mapping and the completed project step instead.
  const siteRef = siteRowId &&
    provisioning.some((step) => step.step === "crawlseo_project" && step.state === "done") &&
    provisioning.some((step) => step.step === seoStep && step.state === "done")
    ? crawlseoSiteRef(customerId, siteRowId) : null;
  let context: SiteContext | null = null;
  let contextUnavailable = false;
  if (siteRef) {
    try {
      if (await crawlseoConfigured()) context = await readSiteContext(siteRef);
      else contextUnavailable = true;
    } catch {
      contextUnavailable = true;
    }
  }
  const about = context
    ? [
        { label: "Who you're talking to", value: field(context.audience) },
        { label: "What you offer", value: field(context.services) },
        { label: "Topics you cover", value: field(context.topics) },
        { label: "How you sound", value: field(context.brandVoice) },
        { label: "Who you compete with", value: field(context.competitors) },
        { label: "Language", value: field(context.language) },
      ]
    : [];
  const profileSyncMessage = !profile ? "Not saved yet — Save creates this business profile."
    : profile.sync_state === "synced" ? "Saved in platform. CrawlSEO reports this profile synced."
      : profile.sync_state === "failed" ? `Saved in platform. CrawlSEO sync failed (${profile.sync_detail ?? "reason not recorded"}).`
        : profile.sync_state === "not-connected" ? "Saved in platform. No CrawlSEO site is connected."
          : "Saved in platform. CrawlSEO sync status is not confirmed.";

  // Who makes marketing decisions: the explicit designation, and whether this viewer, a current
  // admin of the business's organisation by Clerk's answer now, may change it.
  const identity = await readCustomerIdentity(customerId);
  const marketingOwner = await currentMarketingOwner(database, customerId);
  const designator = identity ? await mayDesignateMarketingOwner(database, customerId, identity) : null;
  let members: OrganizationMember[] | null = null;
  if (designator) {
    try {
      members = await clerkMemberships.members(designator.organizationId);
    } catch (error) {
      console.error("[settings] organisation members", error instanceof Error ? error.message : error);
    }
  }

  const google = googleRecord(provisioning.find((step) => step.step === googleStep));
  const base = `/c/${encodeURIComponent(customerId)}`;
  const siteSettingsHref = siteRowId ? `${base}/site/${encodeURIComponent(siteRowId)}/settings` : null;
  const connections = [
    { name: "Search Console", ...propertyState(google?.gsc, Boolean(google)) },
    { name: "Google Analytics", ...propertyState(google?.ga4, Boolean(google)) },
  ];

  return (
    <div className="ws-root ws-settings-live">
      <section className="ws-space" aria-labelledby="ws-settings-title">
        <p className="ws-eyebrow">Settings</p>
        <h1 id="ws-settings-title" className="ws-title">Settings</h1>
        <p className="ws-lede">Business profile, connections and service information.</p>

        <section id="connections" className="ws-card" aria-labelledby="ws-connections-title">
          <p className="ws-eyebrow">Connections</p>
          <h2 id="ws-connections-title" className="ws-h3">Google Search Console and Analytics</h2>
          {!sites.length ? (
            <p className="ws-empty">This account has no site yet, so there is nothing to connect.</p>
          ) : !siteRowId ? (
            <SiteChoice customerId={customerId} sites={sites} section="settings" />
          ) : (
            <>
              <ul className="ws-coverage">
                {connections.map((connection) => (
                  <li key={connection.name} className="ws-coverage-item">
                    <b>{connection.name}</b>
                    <span className="ws-badge" data-tone={connection.tone}>{connection.label}</span>
                    <small>{connection.note}</small>
                  </li>
                ))}
              </ul>
              <p className="ws-muted ws-small">
                {google ? `Last access check ${checkedDay(google.checkedAt)}.` : "No access check recorded."}
                {google?.error ? ` ${google.error}` : ""} Which days each source holds is shown under Analytics coverage.
              </p>
              <div className="ws-actions">
                {siteSettingsHref ? <a className="ws-ghost" href={siteSettingsHref}>{google ? "Check access again →" : "Connect Google →"}</a> : null}
                <a className="ws-ghost" href={`${base}/analytics?siteId=${encodeURIComponent(siteRowId)}#coverage`}>Analytics coverage →</a>
              </div>
            </>
          )}
        </section>
        <MarketingOwnerSettings
          customerId={customerId}
          returnSite={siteRowId ?? (selection.ok ? undefined : "")}
          designation={marketingOwner}
          members={members}
          canDesignate={Boolean(designator)}
          isOwner={Boolean(identity && marketingOwner && marketingOwner.userId === identity.userId && marketingOwner.organizationId === identity.orgId)}
          result={typeof marketingOwnerResult === "string" ? marketingOwnerResult : null}
        />
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Business profile</h2>
          <p>Saved here first. Downstream sync status is shown after saving.</p>
        </header>
        {gaps.length && selection.ok ? <RecordCta customerId={customerId} gaps={gaps} hasSite={Boolean(siteRowId)} compact /> : null}
        {!profile ? (
          <p className="empty">Nothing is saved yet. Fill in what you know and save it here.</p>
        ) : null}
        <ProfileForm
          action={saveBusinessProfileAction.bind(null, customerId)}
          initialValues={{
            name: profile?.name ?? "",
            services: profile?.services.join("\n") ?? "",
            audience: profile?.audience ?? "",
            market: profile?.market ?? "",
            brand_voice: profile?.brand_voice ?? "",
            goals: profile?.goals.join("\n") ?? "",
            facts: profile?.facts.join("\n") ?? "",
          }}
          syncMessage={profileSyncMessage}
        >
          {profile?.status === "draft" ? (
            <section className="profile-group">
              <h3>Editorial needs your confirmation</h3>
              {profile.brief ? <p>{profile.brief}</p> : null}
              {profile.topics.length ? <p>Topics: {profile.topics.join(", ")}</p> : null}
              <label><input type="checkbox" name="confirmEditorial" value="yes" /> I confirm these business details for writing drafts.</label>
            </section>
          ) : null}
          <section className="profile-group">
            <h3>Business</h3>
            <label><span>Business name</span><input name="name" defaultValue={profile?.name ?? ""} maxLength={120} /></label>
            <label><span>What you offer <small>(one per line)</small></span><textarea name="services" rows={3} defaultValue={profile?.services.join("\n") ?? ""} /></label>
          </section>
          <section className="profile-group">
            <h3>Audience &amp; market</h3>
            <label><span>Who it is for</span><textarea name="audience" rows={2} defaultValue={profile?.audience ?? ""} maxLength={300} /></label>
            <label><span>Where you work</span><input name="market" defaultValue={profile?.market ?? ""} maxLength={120} /></label>
          </section>
          <section className="profile-group">
            <h3>Voice &amp; goals</h3>
            <label><span>How you should sound</span><textarea name="brand_voice" rows={2} defaultValue={profile?.brand_voice ?? ""} maxLength={500} /></label>
            <label><span>What the site should do <small>(one per line)</small></span><textarea name="goals" rows={3} defaultValue={profile?.goals.join("\n") ?? ""} /></label>
          </section>
          <section className="profile-group profile-group-wide">
            <h3>Facts we can state</h3>
            <label><span>Hours, delivery and other useful facts <small>(one per line)</small></span><textarea name="facts" rows={4} defaultValue={profile?.facts.join("\n") ?? ""} /></label>
          </section>
        </ProfileForm>
        <section className="profile-group brandscript-section" aria-labelledby="brandscript-heading">
          <header className="brandscript-head">
            <h3 id="brandscript-heading">Your customers and story</h3>
            {brandscript ? (
              <p>This is the story you accepted. Edit it any time; saving publishes the new version.</p>
            ) : draftBrandscript ? (
              <p>
                <span className="pill" data-tone="calm">Draft from CrawlSEO</span>{" "}
                This draft is based on your profile and facts, but it is not part of your record yet.
                Edit anything that does not sound right, then accept it.
              </p>
            ) : (
              <p className="muted">No story yet. Once one is drafted for your business, it appears here for you to review and accept.</p>
            )}
          </header>
          {profile && (brandscript || draftBrandscript) ? (
            <BrandscriptForm
              key={brandscript ? "owner" : "draft"}
              action={saveBrandscriptAction.bind(null, customerId)}
              initialBrandscript={brandscript ?? draftBrandscript!.brandscript}
              submitLabel={brandscript ? "Save story" : "Accept story"}
              syncMessage={profileSyncMessage}
              goals={profile.goals}
              draft={!brandscript && Boolean(draftBrandscript)}
            />
          ) : null}
        </section>
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Service configuration</h2>
          <p>Current channel state and recorded schedule. These settings are read-only here.</p>
        </header>
        <div className="settings-list">
          {Object.entries(LANES).map(([id, copy]) => {
            const config = configs.find((row) => row.lane === id);
            return (
              <div key={id} className="setting" data-off={config?.enabled ? undefined : "true"}>
                <div className="setting-head">
                  <span className="channel-icon">
                    <Icon name={id} size={20} />
                  </span>
                  <div>
                    <h3>{copy.name}</h3>
                    <p>{copy.what}</p>
                  </div>
                  <span className="pill" data-tone={config?.enabled ? "good" : "calm"}>
                    {config?.enabled ? "On" : "Not set up"}
                  </span>
                </div>
                {config?.enabled ? (
                  <>
                    <p className="setting-when">
                      <Icon name="clock" size={14} /> {friendlySchedule(config.scheduleText) ?? "Schedule not recorded"}
                    </p>
                    <p className="setting-when muted">Instructions are managed by the service configuration.</p>
                  </>
                ) : (
                  <p className="setting-when muted">No active configuration is recorded.</p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Setup</h2>
          <p>Setup for this account{siteRowId ? " and the selected website" : ""}. Automatic setup steps are retried if they fail.</p>
        </header>
        {siteSettingsHref ? (
          <p className="muted small">
            <a href={siteSettingsHref}>Site settings: connect Google Search Console and Analytics</a>
          </p>
        ) : null}
        {provisioning.length ? (
          <div className="settings-list">
            {provisioning.map((step) => (
              <div key={step.step} className="setting" data-off={step.state === "done" ? undefined : "true"}>
                <div className="setting-head">
                  <div>
                    <h3>
                      {step.step === "crawlseo_project"
                        ? "SEO project"
                        : step.step.startsWith("crawlseo_site:")
                          ? "SEO site"
                          : step.step.startsWith("google:")
                            ? "Google connection"
                            : step.step.startsWith("site_deleted:")
                              ? `Deleted site ${step.step.slice("site_deleted:".length)}: cleanup`
                              : step.step}
                    </h3>
                    {step.lastError ? <p>{step.lastError}</p> : null}
                  </div>
                  <span className="pill" data-tone={step.state === "done" ? "good" : step.state === "failed" || step.state === "blocked" ? "calm" : undefined}>
                    {step.state === "pending" ? "Waiting" : step.state === "running" ? "Running" : step.state === "done" ? "Done" : step.state === "failed" ? "Failed" : "Blocked"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty">No setup steps are recorded yet.</p>
        )}
      </section>

      <section className="block">
        <header className="block-head">
          <h2>SEO context fallback</h2>
          <p>Read-only CrawlSEO profile data, used when available.</p>
        </header>
        {!sites.length ? (
          <p className="empty">There is no website to show SEO context for yet.</p>
        ) : !siteRowId ? (
          <p className="empty">Choose a website under Connections to see its SEO context.</p>
        ) : !siteRef ? (
          <p className="empty">This website does not have a recorded CrawlSEO connection yet.</p>
        ) : contextUnavailable ? (
          <p className="heads-up">We couldn&apos;t load this just now. Try again in a minute.</p>
        ) : context ? (
          <dl className="about">
            {about.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd className={row.value ? undefined : "muted"}>{row.value ?? "Not written down yet"}</dd>
              </div>
            ))}
          </dl>
        ) : <p className="empty">No SEO context is recorded.</p>}
      </section>

      {session.role === "operator" ? (
        <details className="block operator">
          <summary>For the weareheadless team: account connections</summary>
          <table>
            <thead>
              <tr>
                <th>System</th>
                <th>Value</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {bindings.map((binding) => (
                <tr key={`${binding.system}-${binding.value}`}>
                  <td>{binding.system}</td>
                  <td>{binding.value}</td>
                  <td>{binding.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Website bindings are not listed here. More than one value for a system means this customer&apos;s history arrives under more than one name.</p>
        </details>
      ) : null}
    </div>
  );
}
