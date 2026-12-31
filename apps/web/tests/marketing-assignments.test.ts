import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { D1Database, D1PreparedStatement, D1Value } from "@/lib/d1";
import {
  linkAcceptedTaskToJob, missingAcceptedTaskContract,
  type AcceptedTask, type AcceptedTaskSource, type AssignmentLinkCommand,
} from "@/lib/marketing-assignments";
import type { MarketingOwnerFence } from "@/lib/marketing-owner";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";

/** Disposable data only: one business with two sites, another business, synthetic Jobs. */
const business = "fixture-business";
const other = "fixture-other";
const org = `org_${"fixture-business"}`;
const site = "site-a";
const sibling = "site-b";
const owner: MarketingOwnerFence = { actorId: "user_owner", organizationId: org, designationId: "grant-current" };

let fixture: ReturnType<typeof testDatabase>;
let reported: AcceptedTask | null | { unavailable: string };
let beforeWrite: (() => void) | null;

const source: AcceptedTaskSource = { async read() { return reported; } };

function racing(database: D1Database): D1Database {
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => ({
    bind: (...values: D1Value[]) => wrap(sql, statement.bind(...values)),
    first: <T>() => statement.first<T>(),
    all: <T>() => statement.all<T>(),
    run: async () => {
      if (beforeWrite && sql.startsWith("INSERT INTO marketing_assignment_links")) {
        const change = beforeWrite;
        beforeWrite = null;
        change();
      }
      return statement.run();
    },
  });
  return { prepare: (sql) => wrap(sql, database.prepare(sql)), batch: (statements) => database.batch(statements) };
}

function seedJob(id: string, customerId: string, destinationRef: string, delivery = "draft", occurrence = "manual:r1") {
  const definition = JSON.stringify({ jobId: id, customerId, definitionRevision: 1, contentKind: "article",
    instruction: "Prepare the booking article", subject: "Booking", locales: ["en"], destinationRef, target: null, delivery,
    schedule: { kind: "manual" } });
  fixture.sqlite.prepare(`INSERT INTO content_jobs (id, customer_id, content_kind, instruction, destination_ref, delivery,
    created_by, created_at, updated_at) VALUES (?, ?, 'article', 'Prepare the booking article', ?, ?, 'user_owner',
    '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(id, customerId, destinationRef, delivery);
  fixture.sqlite.prepare(`INSERT INTO content_job_runs (id, job_id, definition_revision, definition_json, occurrence_key,
    trigger, stage, outcome, generation_key, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 'manual', 'claimed', 'running',
    ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(`run-${id}`, id, definition, occurrence, `gen-${id}`);
}

const task = (overrides: Partial<AcceptedTask> = {}): AcceptedTask => ({
  funnelTaskId: "funnel-1", actionRevision: 2, status: "accepted",
  scope: { business, project: `platform:${business}`, site: `platform:${business}:${site}` },
  planRevision: 4, contextRevision: 7, designationId: owner.designationId,
  commission: { system: "crawlseo_agent_task", id: "agent-task-1" }, ...overrides,
});

const command = (overrides: Partial<AssignmentLinkCommand> = {}): AssignmentLinkCommand => ({
  customerId: business, siteId: site, retryId: "link-1", funnelTaskId: "funnel-1", actionRevision: 2,
  planRevision: 4, contextRevision: 7,
  scope: { business, project: `platform:${business}`, site: `platform:${business}:${site}` },
  job: { jobId: "job-1", definitionRevision: 1, occurrenceKey: "manual:r1", runId: "run-job-1" },
  commission: { system: "crawlseo_agent_task", id: "agent-task-1" }, ...overrides,
});

const links = () => fixture.sqlite.prepare("SELECT funnel_task_id, action_revision, run_id FROM marketing_assignment_links").all();
const link = (input: unknown = command(), authority = owner) => linkAcceptedTaskToJob(racing(fixture.database), authority, input, source);

beforeEach(() => {
  fixture = testDatabase();
  reported = task();
  beforeWrite = null;
  for (const id of [business, other]) {
    seedCustomer(fixture.sqlite, id);
    seedBinding(fixture.sqlite, id, "clerk_org", `org_${id}`);
  }
  seedCrawlseo(fixture.sqlite, business, [site, sibling]);
  seedCrawlseo(fixture.sqlite, other, ["site-other"]);
  const insert = fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')");
  insert.run(site, business, "https://a.invalid");
  insert.run(sibling, business, "https://b.invalid");
  insert.run("site-other", other, "https://other.invalid");
  fixture.sqlite.prepare("INSERT INTO marketing_plans VALUES (?, 7, 0, 4)").run(business);
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations (id, customer_id, organization_id, user_id, designated_by,
    designated_at) VALUES ('grant-current', ?, ?, 'user_owner', 'user_admin', '2026-12-01T00:00:00Z')`).run(business, org);
  seedJob("job-1", business, site);
});

afterEach(() => fixture.sqlite.close());

describe("accepted task to Job occurrence link", () => {
  it("fails closed with the default source: the accepted-task contract does not exist yet", async () => {
    await expect(linkAcceptedTaskToJob(fixture.database, owner, command(), missingAcceptedTaskContract))
      .resolves.toEqual({ state: "unavailable", reason: "accepted_task_contract_missing" });
    await expect(linkAcceptedTaskToJob(fixture.database, owner, command())).resolves.toMatchObject({ state: "unavailable" });
    expect(links()).toEqual([]);
  });

  it("links the exact accepted task to the exact occurrence, and replays only while it still holds", async () => {
    const first = await link();
    expect(first).toMatchObject({ state: "linked" });
    expect(fixture.sqlite.prepare(`SELECT native_business, native_project, native_site, plan_revision, context_revision,
      designation_id, actor_id, job_id, definition_revision, occurrence_key, commission_system, commission_id
      FROM marketing_assignment_links`).get()).toEqual({
      native_business: business, native_project: `platform:${business}`, native_site: `platform:${business}:${site}`,
      plan_revision: 4, context_revision: 7, designation_id: "grant-current", actor_id: "user_owner", job_id: "job-1",
      definition_revision: 1, occurrence_key: "manual:r1", commission_system: "crawlseo_agent_task", commission_id: "agent-task-1",
    });
    await expect(link()).resolves.toEqual({ state: "replay", linkId: (first as { linkId: string }).linkId });
    // Replay is never authority on its own: after the grant is revoked it is stale, and nothing changes.
    fixture.sqlite.prepare("UPDATE marketing_owner_designations SET revoked_by = 'user_admin', revoked_at = '2026-12-31T00:00:00Z'").run();
    await expect(link()).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
    expect(links()).toHaveLength(1);
  });

  it("refuses a reused retry id with a different command", async () => {
    await link();
    seedJob("job-2", business, site);
    await expect(link(command({ job: { jobId: "job-2", definitionRevision: 1, occurrenceKey: "manual:r1", runId: "run-job-2" } })))
      .resolves.toEqual({ state: "conflict", reason: "retry_reused" });
  });

  it("keeps one occurrence per task revision, one task per occurrence and one link per commission", async () => {
    await link();
    seedJob("job-2", business, site);
    const job2 = { jobId: "job-2", definitionRevision: 1, occurrenceKey: "manual:r1", runId: "run-job-2" };
    // The same task revision to another Job.
    await expect(link(command({ retryId: "link-2", job: job2 }))).resolves.toEqual({ state: "conflict", reason: "identity_already_linked" });
    // Another task to the same occurrence.
    reported = task({ funnelTaskId: "funnel-2", commission: null });
    await expect(link(command({ retryId: "link-3", funnelTaskId: "funnel-2", commission: null })))
      .resolves.toEqual({ state: "conflict", reason: "identity_already_linked" });
    // Another task carrying the same commission.
    reported = task({ funnelTaskId: "funnel-3" });
    await expect(link(command({ retryId: "link-4", funnelTaskId: "funnel-3", job: job2 })))
      .resolves.toEqual({ state: "conflict", reason: "identity_already_linked" });
    expect(links()).toHaveLength(1);
    // A newer action revision of the same task is a new, separate link.
    reported = task({ actionRevision: 3, commission: null });
    await expect(link(command({ retryId: "link-5", actionRevision: 3, job: job2, commission: null })))
      .resolves.toMatchObject({ state: "linked" });
  });

  it("refuses every claim that differs from the accepted task, with no inference", async () => {
    const cases: [Partial<AcceptedTask>, Partial<AssignmentLinkCommand>, string, string][] = [
      [{ status: "proposed" }, {}, "stale", "task_not_accepted"],
      [{ actionRevision: 3 }, {}, "stale", "action_revision"],
      [{ planRevision: 5 }, {}, "stale", "plan_revision"],
      [{ contextRevision: 8 }, {}, "stale", "plan_revision"],
      [{ designationId: "grant-previous" }, {}, "stale", "designation"],
      [{ scope: { business, project: `platform:${business}`, site: `platform:${business}:${sibling}` } }, {}, "refused", "native_scope_mismatch"],
      [{ commission: { system: "crawlseo_agent_task", id: "agent-task-9" } }, {}, "refused", "commission_mismatch"],
      [{ commission: null }, {}, "refused", "commission_mismatch"],
      [{ funnelTaskId: "funnel-9" }, {}, "refused", "task_mismatch"],
      [{}, { scope: { business: other, project: `platform:${business}`, site: `platform:${business}:${site}` } }, "refused", "native_business_mismatch"],
      [{}, { siteId: "site-other" }, "refused", "site_not_in_business"],
      [{}, { job: { jobId: "job-1", definitionRevision: 2, occurrenceKey: "manual:r1", runId: "run-job-1" } }, "refused", "occurrence_mismatch"],
      [{}, { job: { jobId: "job-1", definitionRevision: 1, occurrenceKey: "manual:r2", runId: "run-job-1" } }, "refused", "occurrence_mismatch"],
    ];
    for (const [reportedChange, commandChange, state, reason] of cases) {
      reported = task(reportedChange);
      await expect(link(command(commandChange)), reason).resolves.toEqual({ state, reason });
    }
    reported = null;
    await expect(link()).resolves.toEqual({ state: "stale", reason: "task_not_found" });
    // A subject-shaped or URL-shaped claim is not part of the contract at all.
    await expect(link({ ...command(), subject: "Booking" })).resolves.toEqual({ state: "refused", reason: "invalid_command" });
    expect(links()).toEqual([]);
  });

  it("refuses a Job that is not a draft preparation for this exact business and site", async () => {
    const attempt = async (id: string, customerId: string, destination: string, delivery = "draft") => {
      seedJob(id, customerId, destination, delivery);
      return link(command({ retryId: `link-${id}`, job: { jobId: id, definitionRevision: 1, occurrenceKey: "manual:r1", runId: `run-${id}` } }));
    };
    await expect(attempt("job-publish", business, site, "publish")).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
    await expect(attempt("job-sibling", business, sibling)).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
    // A destination named by a binding or left empty does not name a site, so it cannot be linked.
    await expect(attempt("job-binding", business, "wix-site-ref")).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
    await expect(attempt("job-other", other, "site-other")).resolves.toEqual({ state: "refused", reason: "occurrence_mismatch" });
    expect(links()).toEqual([]);
  });

  describe("fenced in the write itself", () => {
    const changes: [string, () => void][] = [
      ["the grant is revoked", () => fixture.sqlite.prepare(`UPDATE marketing_owner_designations SET revoked_by = 'user_admin',
        revoked_at = '2026-12-31T00:00:00Z'`).run()],
      ["the grant is replaced", () => {
        fixture.sqlite.prepare(`UPDATE marketing_owner_designations SET revoked_by = 'user_admin', revoked_at = '2026-12-31T00:00:00Z'`).run();
        fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations (id, customer_id, organization_id, user_id, designated_by,
          designated_at) VALUES ('grant-next', ?, ?, 'user_owner', 'user_admin', '2026-12-31T00:00:00Z')`).run(business, org);
      }],
      ["the business is rebound", () => fixture.sqlite.prepare("UPDATE bindings SET value = 'org_moved' WHERE customer_id = ? AND system = 'clerk_org'").run(business)],
      ["the plan moves", () => fixture.sqlite.prepare("UPDATE marketing_plans SET plan_revision = 5").run()],
      ["the context moves", () => fixture.sqlite.prepare("UPDATE marketing_plans SET context_revision = 8").run()],
      ["the site is retired", () => fixture.sqlite.prepare("UPDATE sites SET status = 'failed' WHERE id = ?").run(site)],
      ["the occurrence's definition changes", () => fixture.sqlite.prepare(`UPDATE content_job_runs
        SET definition_json = json_set(definition_json, '$.delivery', 'publish')`).run()],
    ];
    for (const [name, change] of changes) {
      it(`writes no link when ${name} between the checks and the write`, async () => {
        beforeWrite = change;
        await expect(link()).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
        expect(links()).toEqual([]);
      });
    }

    it("turns a concurrent identical link into a replay, and a concurrent other link into a conflict", async () => {
      beforeWrite = () => fixture.sqlite.prepare(`INSERT INTO marketing_assignment_links (id, customer_id, site_id, retry_id,
        command_json, native_business, native_project, native_site, funnel_task_id, action_revision, plan_revision,
        context_revision, designation_id, actor_id, job_id, definition_revision, occurrence_key, run_id, linked_at)
        VALUES ('concurrent', ?, ?, 'link-1', ?, ?, 'p', 's', 'funnel-1', 2, 4, 7, 'grant-current', 'user_owner', 'job-1', 1,
        'manual:r1', 'run-job-1', '2026-12-31T00:00:00Z')`).run(business, site, JSON.stringify(command()), business);
      await expect(link()).resolves.toEqual({ state: "replay", linkId: "concurrent" });
      fixture.sqlite.prepare("DELETE FROM marketing_assignment_links").run();
      beforeWrite = () => fixture.sqlite.prepare(`INSERT INTO marketing_assignment_links (id, customer_id, site_id, retry_id,
        command_json, native_business, native_project, native_site, funnel_task_id, action_revision, plan_revision,
        context_revision, designation_id, actor_id, job_id, definition_revision, occurrence_key, run_id, linked_at)
        VALUES ('other-form', ?, ?, 'link-other', '{}', ?, 'p', 's', 'funnel-1', 2, 4, 7, 'grant-current', 'user_owner', 'job-1', 1,
        'manual:r1', 'run-job-1', '2026-12-31T00:00:00Z')`).run(business, site, business);
      await expect(link()).resolves.toEqual({ state: "conflict", reason: "identity_already_linked" });
      expect(fixture.sqlite.prepare("SELECT id FROM marketing_assignment_links").all()).toEqual([{ id: "other-form" }]);
    });

    it("refuses an authority whose actor or organisation differs from its grant", async () => {
      await expect(link(command(), { ...owner, actorId: "user_other" })).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
      await expect(link(command(), { ...owner, organizationId: "org_other" })).resolves.toEqual({ state: "stale", reason: "no_longer_current" });
      expect(links()).toEqual([]);
    });
  });

  it("is disabled: no live route, action, worker or producer imports it", () => {
    const root = join(__dirname, "..", "src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(entry) && !path.endsWith(join("lib", "marketing-assignments.ts"))) files.push(path);
      }
    };
    walk(root);
    expect(files.filter((path) => readFileSync(path, "utf8").includes("marketing-assignments"))).toEqual([]);
  });
});
