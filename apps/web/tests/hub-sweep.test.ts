import { describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import type { MailMessage } from "@/lib/hub/abilities";
import { sweepHubDeliveries } from "@/lib/hub/sweep";
import type { HubDeps } from "@/lib/hub/events";

type Run = { id: string; site_id: string; event_type: string; ref: string; ability: string; status: string; attempts: number; updated_at: string; error: string | null };
type Site = { id: string; customer_id: string; status: string; provider: string };

class SweepD1 {
  sites: Site[] = [];
  runs: Run[] = [];
  checked = new Map<string, string>();
  prepare(sql: string) {
    const first = async (b: unknown[]) => {
      if (sql.includes("FROM sites WHERE")) return this.sites.find((s) => s.id === b[0]) ?? null;
      if (sql.includes("FROM hub_runs")) return this.runs.find((r) => r.site_id === b[0] && r.event_type === b[1] && r.ref === b[2] && r.ability === b[3]) ?? null;
      if (sql.includes("FROM customers")) return { name: "Studio" };
      return null;
    };
    const all = async (b: unknown[] = []) => {
      if (sql.includes("FROM hub_runs") && sql.includes("status='failed'")) {
        const now = Date.parse(String(b[0]));
        const stale = Date.parse(String(b[1]));
        return { results: this.runs.filter((r) =>
          (r.status === "failed" && r.attempts < 3 && Date.parse(r.updated_at) + r.attempts * 5 * 60_000 <= now) ||
          (r.status === "queued" && r.attempts < 3 && r.updated_at < String(b[1]) && Date.parse(r.updated_at) < stale),
        ).sort((a,b) => a.updated_at.localeCompare(b.updated_at)).slice(0,20) };
      }
      if (sql.includes("FROM hub_runs") && sql.includes("status='queued'")) return { results: this.runs.filter((r) => r.status === "queued" && r.attempts >= 3) };
      if (sql.includes("FROM sites s LEFT JOIN hub_sweep")) return { results: this.sites.filter((s) => s.status === "ready" && s.provider === "emdash").sort((a,b) => (this.checked.get(a.id) ?? "").localeCompare(this.checked.get(b.id) ?? "")).slice(0,5) };
      return { results: [] };
    };
    const run = async (b: unknown[]) => {
      if (sql.includes("INSERT INTO hub_runs")) {
        const [, site, event, ref, ability, at] = b as string[];
        if (this.runs.some((r) => r.site_id === site && r.event_type === event && r.ref === ref && r.ability === ability)) return { meta: { changes: 0 } };
        this.runs.push({ id: b[0] as string, site_id: site!, event_type: event!, ref: ref!, ability: ability!, status: "queued", attempts: 1, updated_at: at!, error: null });
        return { meta: { changes: 1 } };
      }
      if (sql.includes("attempts=attempts+1")) {
        const row = this.runs.find((r) => r.id === b[0]);
        if (!row || row.attempts >= 3 || !(row.status === "failed" || (row.status === "queued" && row.updated_at < String(b[2])))) return { meta: { changes: 0 } };
        row.status = "queued"; row.attempts++; row.updated_at = String(b[1]); row.error = null;
        return { meta: { changes: 1 } };
      }
      if (sql.includes("UPDATE hub_runs")) {
        if (sql.includes("attempts >= 3")) {
          const staleBefore = String(b[1]);
          let changes = 0;
          for (const row of this.runs) {
            if (row.status === "queued" && row.attempts >= 3 && row.updated_at < staleBefore) {
              row.status = "failed";
              row.error = "the delivery did not finish";
              row.updated_at = String(b[0]);
              changes++;
            }
          }
          return { meta: { changes } };
        }
        const row = this.runs.find((r) => r.id === b[0]);
        if (row) { row.status = String(b[1]); row.error = b[2] as string | null; row.updated_at = String(b[3]); }
        return { meta: { changes: row ? 1 : 0 } };
      }
      if (sql.includes("INSERT INTO hub_sweep")) { this.checked.set(String(b[0]), String(b[1])); return { meta: { changes: 1 } }; }
      return { meta: { changes: 0 } };
    };
    return { bind: (...b: unknown[]) => ({ first: () => first(b), all: () => all(b), run: () => run(b) }), all: () => all() };
  }
}

const deps = (delivered: MailMessage[], previews: (siteId: string) => Promise<Array<{ id: string; data?: Record<string, unknown> }>>): HubDeps & { readPreviews: typeof previews } => ({
  readSubmission: async (siteId, id) => ({ id, form: "contact", page: "/", name: "A", email: "a@example.com", message: "hi", fields: {} }),
  ownerEmails: async () => ["owner@example.com"],
  deliver: async (mail) => { delivered.push(mail); return { messageId: "id" }; },
  readPreviews: previews,
});
const stamp = (ms: number) => new Date(ms).toISOString();

describe("hub delivery sweep", () => {
  it("honours attempt backoff and retries at most 20 eligible runs", async () => {
    const db = new SweepD1();
    const now = Date.parse("2026-12-26T12:00:00Z");
    db.sites.push({ id: "demo", customer_id: "c", status: "ready", provider: "emdash" });
    for (let n = 0; n < 22; n++) db.runs.push({
      id: `r${n}`, site_id: "demo", event_type: "form.submitted", ref: `ref${n}`, ability: "mail.deliver",
      status: "failed", attempts: 1, updated_at: stamp(now - (n < 21 ? 5 : 4) * 60_000), error: "failure",
    });
    const delivered: MailMessage[] = [];
    const result = await sweepHubDeliveries(db as unknown as D1Database, now, deps(delivered, async () => []));
    expect(result.retried).toBe(20);
    expect(delivered).toHaveLength(20);
    expect(db.runs.find((r) => r.id === "r21")?.attempts).toBe(1);
  });

  it("finds only recent stored submissions, visits five least-recently checked sites, and advances checked_at on failed reads", async () => {
    const db = new SweepD1();
    const now = Date.parse("2026-12-26T12:00:00Z");
    for (let n = 0; n < 7; n++) db.sites.push({ id: `s${n}`, customer_id: "c", status: "ready", provider: "emdash" });
    db.checked.set("s0", stamp(now - 1_000)); db.checked.set("s1", stamp(now - 500));
    const visited: string[] = [];
    const delivered: MailMessage[] = [];
    const result = await sweepHubDeliveries(db as unknown as D1Database, now, {
      ...deps(delivered, async (site) => {
        visited.push(site);
        if (site === "s2") throw new Error("unreachable");
        return [
          { id: "good", data: { received_at: stamp(now - 3 * 60_000) } },
          { id: "missing", data: {} },
          { id: "old", data: { received_at: stamp(now - 25 * 60 * 60_000) } },
          { id: "young", data: { received_at: stamp(now - 60_000) } },
        ];
      }),
    });
    expect(visited).toEqual(["s2", "s3", "s4", "s5", "s6"]);
    expect(result.checked).toBe(5);
    expect(result.missing).toBe(4);
    expect(db.checked.has("s2")).toBe(true);
    expect(delivered).toHaveLength(8);
  });

  it("recovers a stale queued run and marks a stale third attempt failed", async () => {
    const db = new SweepD1();
    const now = Date.parse("2026-12-26T12:00:00Z");
    db.sites.push({ id: "demo", customer_id: "c", status: "ready", provider: "wix" });
    db.runs.push(
      { id: "stale-two", site_id: "demo", event_type: "form.submitted", ref: "q2", ability: "mail.deliver", status: "queued", attempts: 2, updated_at: stamp(now - 16 * 60_000), error: null },
      { id: "stale-three", site_id: "demo", event_type: "form.submitted", ref: "q3", ability: "mail.deliver", status: "queued", attempts: 3, updated_at: stamp(now - 16 * 60_000), error: null },
    );
    const delivered: MailMessage[] = [];
    await sweepHubDeliveries(db as unknown as D1Database, now, deps(delivered, async () => []));
    expect(db.runs.find((row) => row.id === "stale-two")).toMatchObject({ status: "sent", attempts: 3 });
    expect(db.runs.find((row) => row.id === "stale-three")).toMatchObject({ status: "failed", error: "the delivery did not finish" });
    expect(delivered).toHaveLength(1);
  });

  it("retries a failed acknowledgement to the visitor, not the owners", async () => {
    const db = new SweepD1();
    const now = Date.parse("2026-12-26T12:00:00Z");
    db.sites.push({ id: "demo", customer_id: "c", status: "ready", provider: "wix" });
    db.runs.push({ id: "ack-failed", site_id: "demo", event_type: "form.submitted", ref: "submission", ability: "mail.deliver:ack", status: "failed", attempts: 1, updated_at: stamp(now - 6 * 60_000), error: "temporary failure" });
    const delivered: MailMessage[] = [];
    await sweepHubDeliveries(db as unknown as D1Database, now, {
      ...deps(delivered, async () => []),
      readSubmission: async () => ({ id: "submission", form: "contact", page: "/", name: "A", email: "visitor@example.com", message: "hi", fields: {} }),
    });
    expect(db.runs.find((r) => r.id === "ack-failed")).toMatchObject({ status: "sent", attempts: 2 });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.to).toEqual(["visitor@example.com"]);
  });
});
