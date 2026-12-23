import { saveBrandscriptAction, saveBusinessProfileAction } from "@/app/c/[customerId]/settings/actions";
import { Icon } from "@/components/icon";
import { RecordCta } from "@/components/record-cta";
import { requireAccess } from "@/lib/auth";
import { crawlseoConfigured, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { db } from "@/lib/db";
import { readDraftBrandscript } from "@/lib/owner-context";
import { LANES, friendlySchedule } from "@/lib/plain";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { readBindings } from "@/lib/views";
import { readTenantProvisioning } from "@/lib/tenant-provisioning";
import "@/components/setup-workspace.css";
import { BrandscriptForm } from "@/components/brandscript-form";
import { ProfileForm } from "@/components/profile-form";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

function field(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ") || null;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default async function SettingsPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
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
  const bindings = await readBindings(database, customerId);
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
  // Whether the assistant can talk at all: it continues a site's conversation, so an account
  // with no site is sent to the intake instead. One existence check, not a site read.
  const siteRows = (
    await database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC").bind(customerId).all<{ id: string }>()
  ).results;
  const hasSite = siteRows.length > 0;
  const siteRowId = siteRows[0]?.id ?? null;
  const siteId = (await readCrawlseoRefs(database, customerId)).site(siteRowId) ?? undefined;
  const provisioning = await readTenantProvisioning(database, customerId);
  let context: SiteContext | null = null;
  let contextError: string | null = null;
  if (siteId && (await crawlseoConfigured())) {
    try {
      context = await readSiteContext(siteId);
    } catch (error) {
      contextError = String(error);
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
  const profileSyncMessage = profile?.sync_state === "synced" ? "Saved in platform. CrawlSEO reports this profile synced."
    : profile?.sync_state === "failed" ? `Saved in platform. CrawlSEO sync failed (${profile.sync_detail ?? "reason not recorded"}).`
      : profile?.sync_state === "not-connected" ? "Saved in platform. No CrawlSEO site is connected."
        : "Saved in platform. CrawlSEO sync status is not confirmed.";

  return (
    <>
      <section className="hero hero-small">
        <h1 className="display-sm">Settings</h1>
        <p className="lede">Business profile and service information.</p>
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Business profile</h2>
          <p>Saved here first. Downstream sync status is shown after saving.</p>
        </header>
        {gaps.length ? <RecordCta customerId={customerId} gaps={gaps} hasSite={hasSite} compact /> : null}
        {profile ? (
          <ProfileForm
            action={saveBusinessProfileAction.bind(null, customerId)}
            initialValues={{
              name: profile.name ?? "",
              services: profile.services.join("\n"),
              audience: profile.audience ?? "",
              market: profile.market ?? "",
              brand_voice: profile.brand_voice ?? "",
              goals: profile.goals.join("\n"),
              facts: profile.facts.join("\n"),
            }}
            syncMessage={profileSyncMessage}
          >
            {profile.status === "draft" ? (
              <section className="profile-group">
                <h3>Editorial needs your confirmation</h3>
                {profile.brief ? <p>{profile.brief}</p> : null}
                {profile.topics.length ? <p>Topics: {profile.topics.join(", ")}</p> : null}
                <label><input type="checkbox" name="confirmEditorial" value="yes" /> I confirm these business details for writing drafts.</label>
              </section>
            ) : null}
            <section className="profile-group">
              <h3>Business</h3>
              <label><span>Business name</span><input name="name" defaultValue={profile.name ?? ""} maxLength={120} /></label>
              <label><span>What you offer <small>(one per line)</small></span><textarea name="services" rows={3} defaultValue={profile.services.join("\n")} /></label>
            </section>
            <section className="profile-group">
              <h3>Audience &amp; market</h3>
              <label><span>Who it is for</span><textarea name="audience" rows={2} defaultValue={profile.audience ?? ""} maxLength={300} /></label>
              <label><span>Where you work</span><input name="market" defaultValue={profile.market ?? ""} maxLength={120} /></label>
            </section>
            <section className="profile-group">
              <h3>Voice &amp; goals</h3>
              <label><span>How you should sound</span><textarea name="brand_voice" rows={2} defaultValue={profile.brand_voice ?? ""} maxLength={500} /></label>
              <label><span>What the site should do <small>(one per line)</small></span><textarea name="goals" rows={3} defaultValue={profile.goals.join("\n")} /></label>
            </section>
            <section className="profile-group profile-group-wide">
              <h3>Facts we can state</h3>
              <label><span>Hours, delivery and other useful facts <small>(one per line)</small></span><textarea name="facts" rows={4} defaultValue={profile.facts.join("\n")} /></label>
            </section>
          </ProfileForm>
        ) : (
          <p className="empty">Nothing is saved yet. The conversation above is the fastest way to give it — you can edit every field here afterwards.</p>
        )}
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
          <p>What the platform has recorded while setting up this account. Failed steps are retried automatically.</p>
        </header>
        {siteRowId ? (
          <p className="muted small">
            <a href={`/c/${customerId}/site/${siteRowId}/settings`}>Site settings: connect Google Search Console and Analytics</a>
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
        {!siteId ? (
          <p className="empty">No CrawlSEO site is connected.</p>
        ) : contextError ? (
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
          <summary>For the weareheadless team: connections</summary>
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
          <p className="muted small">More than one value for a system means this customer&apos;s history arrives under more than one name.</p>
        </details>
      ) : null}
    </>
  );
}
