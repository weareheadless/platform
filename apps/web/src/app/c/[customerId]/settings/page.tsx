import Link from "next/link";

import { requireAccess } from "@/lib/auth";
import { crawlseoConfigured, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { db } from "@/lib/db";
import { readBindings } from "@/lib/views";

function field(value: unknown): string {
  if (value == null || value === "") return "not recorded";
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("; ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default async function SettingsPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  const database = await db();
  const bindings = await readBindings(database, customerId === "all" ? "" : customerId);
  const configs =
    customerId === "all"
      ? []
      : (
          await database
            .prepare(
              `SELECT lc.lane_id AS lane, lc.enabled, lc.schedule_text AS scheduleText, lc.schedule_controlled AS controlled,
                      lc.adapter
                 FROM lane_configs lc WHERE lc.customer_id = ?1 ORDER BY lc.lane_id`,
            )
            .bind(customerId)
            .all<{ lane: string; enabled: number; scheduleText: string | null; controlled: number; adapter: string | null }>()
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

  return (
    <>
      <h1>Settings</h1>
      <p className="sub">Read-only in this release. Guidance prompts become editable in the next one.</p>

      {customerId === "all" ? (
        <p className="empty">Choose a customer to see its lanes, bindings and business context.</p>
      ) : (
        <>
          <h2>Lanes</h2>
          <table>
            <thead>
              <tr>
                <th>Lane</th>
                <th>Enabled</th>
                <th>Schedule</th>
                <th>Adapter</th>
              </tr>
            </thead>
            <tbody>
              {configs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="note">
                    No lane config exists for this customer yet.
                  </td>
                </tr>
              ) : (
                configs.map((config) => (
                  <tr key={config.lane}>
                    <td>{config.lane}</td>
                    <td>{config.enabled ? "yes" : "no"}</td>
                    <td>
                      {config.scheduleText ?? "not recorded"}
                      <div className="note">{config.controlled ? "managed by the platform" : "runs on the box's own clock"}</div>
                    </td>
                    <td>{config.adapter ?? "not recorded"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          <h2>Guidance prompt</h2>
          {configs.map((config) => (
            <div key={config.lane} style={{ marginBottom: "0.75rem" }}>
              <div className="note">{config.lane}</div>
              <textarea
                disabled
                rows={3}
                style={{ width: "100%", padding: "0.5rem", border: "1px solid var(--line)", borderRadius: 8 }}
                placeholder="Editable in the next release. This is where the customer's guidance for this lane will live."
              />
            </div>
          ))}

          <h2>Business context</h2>
          {!siteId ? (
            <p className="empty">This customer has no CrawlSEO site, so there is no business context to show.</p>
          ) : contextError ? (
            <p className="empty">CrawlSEO could not be read: {contextError}</p>
          ) : context ? (
            <>
              <dl className="facts">
                <dt>Audience</dt>
                <dd>{field(context.audience)}</dd>
                <dt>Topics</dt>
                <dd>{field(context.topics)}</dd>
                <dt>Services</dt>
                <dd>{field(context.services)}</dd>
                <dt>Competitors</dt>
                <dd>{field(context.competitors)}</dd>
                <dt>Brand voice</dt>
                <dd>{field(context.brandVoice)}</dd>
                <dt>Language</dt>
                <dd>{field(context.language)}</dd>
              </dl>
              <p className="note">
                Edited in CrawlSEO, read here. The platform never keeps a second copy of business context.
              </p>
            </>
          ) : null}

          {session.role === "operator" ? (
            <>
              <h2>Bindings</h2>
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
              <p className="note">
                The registry is seeded from each system's own records. More than one value for a system means the
                customer's history arrives under more than one name.
              </p>
            </>
          ) : null}
        </>
      )}

      <p className="note">
        <Link href={`/c/${customerId}/overview`}>← Overview</Link>
      </p>
    </>
  );
}
