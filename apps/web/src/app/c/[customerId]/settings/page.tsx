import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { crawlseoConfigured, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { db } from "@/lib/db";
import { LANES, friendlySchedule } from "@/lib/plain";
import { readBindings } from "@/lib/views";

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

  const siteId = bindings.find((binding) => binding.system === "crawlseo_site")?.value;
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

  return (
    <>
      <section className="hero hero-small">
        <h1 className="display-sm">Settings</h1>
        <p className="lede">What we make for you, when, and what we know about your business.</p>
      </section>

      <section className="block">
        <header className="block-head">
          <h2>Your channels</h2>
          <p>Soon you'll be able to give each one your own instructions — the tone, the topics, what to avoid.</p>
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
                    <label className="setting-guide">
                      <span>Your instructions</span>
                      <textarea disabled rows={2} placeholder={`For example: "Keep it warm and short. Never mention prices."  — coming soon`} />
                    </label>
                  </>
                ) : (
                  <p className="setting-when muted">Want this? Ask us and we'll switch it on.</p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="block">
        <header className="block-head">
          <h2>About your business</h2>
          <p>Everything we write starts from this. Something wrong? Tell us and we'll fix it.</p>
        </header>
        {!siteId ? (
          <p className="empty">We haven't written this down for you yet.</p>
        ) : contextError ? (
          <p className="heads-up">We couldn't load this just now. Try again in a minute.</p>
        ) : (
          <dl className="about">
            {about.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd className={row.value ? undefined : "muted"}>{row.value ?? "Not written down yet"}</dd>
              </div>
            ))}
          </dl>
        )}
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
          <p className="muted small">More than one value for a system means this customer's history arrives under more than one name.</p>
        </details>
      ) : null}
    </>
  );
}
