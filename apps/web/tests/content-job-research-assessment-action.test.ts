import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
} from "@/lib/content-job-research-assessment";
import {
  MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR,
  requestManualResearchAssessmentAction,
  type ManualResearchAssessmentActionDeps,
} from "@/lib/content-job-research-assessment-action";
import {
  loadResearchAssessmentReceipt,
  researchAssessmentReceiptHref,
} from "@/lib/content-job-research-assessment-receipt";
import {
  createContentJob,
  isContentJobMessage,
  type ContentJob,
  type ContentJobMessage,
  type ContentJobSend,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database } from "@/lib/d1";
import type { ResearchAssessmentAssignmentResolutionScope } from "@/lib/content-job-research-assessment-admission";
import type { Session } from "@/lib/session";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const ACTION_SOURCE_PATH = fileURLToPath(
  new URL("../src/lib/content-job-research-assessment-action.ts", import.meta.url),
);
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const OTHER_SITE = "s_other_site";
const NOW_MS = Date.parse("2027-04-05T10:00:00Z");
const QUESTION =
  "What changed in Cinderport inner harbour commercial berthing fees for independent cargo barge operators from May 2027, and what should they budget for?";
const INDEPENDENT_RUN_ID = "run_api_fixture_findings_independent_provenance";
const PROFILE_ID = "p_cinderport_desk";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const ASSIGNMENT_ID = "post_api_fixture_independent";
const TOPIC_IDENTITY = "cinderport:inner-harbour-berthing-fees:2027";

type Fixture = {
  companion: { body: { assignment: unknown } };
};

function loadFixture(): Fixture {
  return JSON.parse(
    readFileSync(`${FIXTURE_DIR}/findings_independent_provenance.json`, "utf8"),
  ) as Fixture;
}

function expectedFor(fixture: Fixture): Record<string, unknown> {
  return structuredClone(
    (fixture.companion.body as { assignment: Record<string, unknown> }).assignment,
  );
}

function candidateFor(
  fixture: Fixture,
  job: ContentJob,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    assignmentId: ASSIGNMENT_ID,
    jobId: job.id,
    definitionRevision: job.revision,
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
    profileId: PROFILE_ID,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    topicIdentity: TOPIC_IDENTITY,
    expectedAssignment: expectedFor(fixture),
    ...overrides,
  };
}

async function createManualJob(
  database: ReturnType<typeof testDatabase>["database"],
  ownerId = TENANT,
  siteId = SITE,
): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: ownerId,
      contentKind: "article",
      instruction: QUESTION,
      subject: "Cinderport inner harbour berthing fees",
      locales: ["en"],
      destinationRef: siteId,
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "fixture-owner",
    },
    NOW_MS,
  );
}

function formWith(entries: Array<[string, string]>): FormData {
  const form = new FormData();
  for (const [key, value] of entries) form.append(key, value);
  return form;
}

function customerSession(customerId: string): Session {
  return {
    sub: "fixture-owner",
    role: "customer",
    customerId,
    exp: Math.floor(NOW_MS / 1000) + 3600,
  };
}

function operatorSession(): Session {
  return {
    sub: "fixture-operator",
    role: "operator",
    exp: Math.floor(NOW_MS / 1000) + 3600,
  };
}

type HarnessOptions = {
  resolution?: unknown | (() => Promise<unknown>);
  send?: ContentJobSend | null;
  now?: () => number;
  requireAccess?: (customerId: string) => Promise<Session>;
  db?: () => Promise<D1Database>;
};

type ActionHarness = {
  deps: ManualResearchAssessmentActionDeps;
  events: string[];
  scopes: ResearchAssessmentAssignmentResolutionScope[];
  sent: ContentJobMessage[];
  calls: { auth: string[]; db: number; resolve: number; send: number };
};

function actionHarness(
  database: D1Database,
  fixture: Fixture,
  job: ContentJob,
  options: HarnessOptions = {},
): ActionHarness {
  const events: string[] = [];
  const scopes: ResearchAssessmentAssignmentResolutionScope[] = [];
  const sent: ContentJobMessage[] = [];
  const calls = { auth: [] as string[], db: 0, resolve: 0, send: 0 };
  const requireAccess = async (customerId: string): Promise<Session> => {
    calls.auth.push(customerId);
    events.push(`auth:${customerId}`);
    if (options.requireAccess) return options.requireAccess(customerId);
    return customerSession(customerId);
  };
  const db = async (): Promise<D1Database> => {
    calls.db += 1;
    events.push("db");
    return options.db ? options.db() : database;
  };
  const send =
    options.send === null
      ? null
      : async (message: ContentJobMessage): Promise<void> => {
          calls.send += 1;
          events.push("send");
          if (options.send) {
            await options.send(message);
            return;
          }
          sent.push(message);
        };
  const deps: ManualResearchAssessmentActionDeps = {
    requireAccess,
    db,
    resolveAssignment: async (scope) => {
      calls.resolve += 1;
      events.push("resolve");
      scopes.push(scope);
      if (options.resolution === undefined) return [candidateFor(fixture, job)];
      if (typeof options.resolution === "function") {
        return (options.resolution as () => Promise<unknown>)();
      }
      return options.resolution;
    },
    send,
    now: options.now ?? (() => NOW_MS),
  };
  return { deps, events, scopes, sent, calls };
}

function expectFixedError(outcome: unknown, label?: string): void {
  expect(outcome, label).toEqual({
    kind: "error",
    error: MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR,
  });
  expect(Object.keys(outcome as Record<string, unknown>).sort(), label).toEqual([
    "error",
    "kind",
  ]);
}

function expectNoAssessmentRuns(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  const row = sqlite
    .prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE occurrence_key LIKE ?")
    .get("research_assessment:%") as { n: number };
  expect(row.n).toBe(0);
}

describe("unregistered manual research-assessment action boundary", () => {
  it("authorizes the exact owner first, admits and queues once, and returns only the exact receipt redirect before consumption", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const harness = actionHarness(database, fixture, job);

    const outcome = await requestManualResearchAssessmentAction(
      TENANT,
      job.id,
      formWith([["requestId", "action-success"]]),
      harness.deps,
    );

    expect(harness.calls.auth).toEqual([TENANT]);
    expect(harness.events).toEqual([`auth:${TENANT}`, "db", "resolve", "send"]);
    expect(harness.scopes).toEqual([
      {
        customerId: TENANT,
        jobId: job.id,
        definitionRevision: job.revision,
        siteId: SITE,
      },
    ]);
    expect(harness.sent).toHaveLength(1);
    expect(outcome.kind).toBe("redirect");
    if (outcome.kind !== "redirect") return;
    expect(Object.keys(outcome).sort()).toEqual(["kind", "location"]);

    const executionId =
      new URL(outcome.location, "https://platform.test").searchParams.get("assessment") ?? "";
    expect(executionId).not.toBe("");
    expect(outcome.location).toBe(researchAssessmentReceiptHref(TENANT, job.id, executionId));

    const message = harness.sent[0]!;
    expect(isContentJobMessage(message)).toBe(true);
    expect(message).toEqual({
      kind: "content-job",
      version: 1,
      executionId,
      definitionRevision: job.revision,
      leaseOwner: expect.stringMatching(/^assessment:/),
    });
    const record = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      job.id,
      executionId,
    );
    expect(record).toMatchObject({
      run: {
        id: executionId,
        jobId: job.id,
        definitionRevision: job.revision,
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        attempt: 1,
        leaseOwner: message.leaseOwner,
      },
      dispatch: null,
      result: null,
    });
    expect(record!.run.leaseOwner).toBe(message.leaseOwner);
    // Response returned after enqueue but before any queue consumption or executor side effect.
    expect(await loadResearchAssessmentReceipt(database, TENANT, job.id, executionId, () => NOW_MS)).toEqual({
      state: "available",
      summary: {
        status: "queued",
        title: "Queued",
        detail: "The Editorial research assessment is waiting to start.",
      },
    });

    const wire = JSON.stringify(outcome);
    for (const forbidden of [
      ASSIGNMENT_ID,
      TOPIC_IDENTITY,
      PROFILE_ID,
      PROFILE_HASH,
      INDEPENDENT_RUN_ID,
      QUESTION,
      "assignmentDigest",
      "providerAssignment",
      "queue_unavailable",
      "TOKEN_SHOULD_NOT_LEAK",
    ]) {
      expect(wire).not.toContain(forbidden);
    }
  });

  it("replays the identical request with the same exact redirect and no extra resolver or send", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const firstHarness = actionHarness(database, fixture, job);

    const first = await requestManualResearchAssessmentAction(
      TENANT,
      job.id,
      formWith([["requestId", "action-replay"]]),
      firstHarness.deps,
    );
    expect(first.kind).toBe("redirect");
    if (first.kind !== "redirect") return;
    const executionId =
      new URL(first.location, "https://platform.test").searchParams.get("assessment") ?? "";
    const original = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      job.id,
      executionId,
    );
    expect(original).not.toBeNull();
    expect(firstHarness.sent).toHaveLength(1);

    const replayHarness = actionHarness(database, fixture, job, {
      resolution: async () => {
        throw new Error("replay resolver TOKEN_SHOULD_NOT_LEAK");
      },
      send: async () => {
        throw new Error("replay send TOKEN_SHOULD_NOT_LEAK");
      },
      now: () => NOW_MS + 60_000,
    });
    const replay = await requestManualResearchAssessmentAction(
      TENANT,
      job.id,
      formWith([["requestId", "action-replay"]]),
      replayHarness.deps,
    );

    expect(replay).toEqual(first);
    expect(replayHarness.calls.auth).toEqual([TENANT]);
    expect(replayHarness.calls.db).toBe(1);
    expect(replayHarness.calls.resolve).toBe(0);
    expect(replayHarness.calls.send).toBe(0);
    expect(replayHarness.scopes).toEqual([]);
    expect(replayHarness.sent).toEqual([]);
    expect(firstHarness.sent).toHaveLength(1);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, job.id, executionId),
    ).toEqual(original);
    expect(JSON.stringify(replay)).not.toContain("TOKEN_SHOULD_NOT_LEAK");
  });

  it("denies all, wrong-scope, malformed and invalid targets before any DB or resolver access", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const form = formWith([["requestId", "action-denied"]]);

    const cases: Array<{
      label: string;
      customerId: string;
      jobId: string;
      session: () => Session;
    }> = [
      { label: "all owner", customerId: "all", jobId: job.id, session: operatorSession },
      {
        label: "wrong owner scope",
        customerId: TENANT,
        jobId: job.id,
        session: () => customerSession(OTHER_TENANT),
      },
      {
        label: "missing session owner",
        customerId: TENANT,
        jobId: job.id,
        session: () => ({ sub: "customer-without-org", role: "customer", exp: NOW_MS }) as Session,
      },
      {
        label: "invalid owner identifier",
        customerId: "bad owner!",
        jobId: job.id,
        session: operatorSession,
      },
      {
        label: "invalid job identifier",
        customerId: TENANT,
        jobId: "bad job!",
        session: () => customerSession(TENANT),
      },
    ];

    for (const entry of cases) {
      const harness = actionHarness(database, fixture, job, {
        requireAccess: async () => entry.session(),
      });
      const outcome = await requestManualResearchAssessmentAction(
        entry.customerId,
        entry.jobId,
        form,
        harness.deps,
      );
      expectFixedError(outcome, entry.label);
      expect(harness.calls.auth, entry.label).toEqual([entry.customerId]);
      expect(harness.events, entry.label).toEqual([`auth:${entry.customerId}`]);
      expect(harness.calls.db, entry.label).toBe(0);
      expect(harness.calls.resolve, entry.label).toBe(0);
      expect(harness.calls.send, entry.label).toBe(0);
      expect(harness.sent, entry.label).toEqual([]);
    }
    expectNoAssessmentRuns(sqlite);

    const sentinel = new Error("auth redirect sentinel");
    const deniedHarness = actionHarness(database, fixture, job, {
      requireAccess: async () => {
        throw sentinel;
      },
    });
    await expect(
      requestManualResearchAssessmentAction(TENANT, job.id, form, deniedHarness.deps),
    ).rejects.toBe(sentinel);
    expect(deniedHarness.calls.auth).toEqual([TENANT]);
    expect(deniedHarness.calls.db).toBe(0);
    expect(deniedHarness.calls.resolve).toBe(0);
    expect(deniedHarness.calls.send).toBe(0);
    expectNoAssessmentRuns(sqlite);
  });

  it("rejects missing, repeated, extra, malformed and caller-supplied pin form fields before DB or resolver access", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
    const fixture = loadFixture();
    const job = await createManualJob(database);

    const variants: Array<{ label: string; form: FormData }> = [
      { label: "empty form", form: new FormData() },
      { label: "empty request id", form: formWith([["requestId", ""]]) },
      { label: "blank request id", form: formWith([["requestId", "   "]]) },
      { label: "invalid request id", form: formWith([["requestId", "bad request!"]]) },
      { label: "overlong request id", form: formWith([["requestId", "a".repeat(121)]]) },
      {
        label: "repeated request id",
        form: formWith([
          ["requestId", "action-one"],
          ["requestId", "action-two"],
        ]),
      },
      {
        label: "caller-supplied site pin",
        form: formWith([
          ["requestId", "action-pin-site"],
          ["siteId", SITE],
        ]),
      },
      {
        label: "caller-supplied provider assignment pin",
        form: formWith([
          ["requestId", "action-pin-assignment"],
          ["providerAssignment", JSON.stringify(candidateFor(fixture, job))],
        ]),
      },
      {
        label: "caller-supplied assignment digest pin",
        form: formWith([
          ["requestId", "action-pin-digest"],
          ["assignmentDigest", `sha256:${"a".repeat(64)}`],
        ]),
      },
      {
        label: "caller-supplied definition revision pin",
        form: formWith([
          ["requestId", "action-pin-revision"],
          ["definitionRevision", "2"],
        ]),
      },
      {
        label: "caller-supplied owner pin",
        form: formWith([
          ["requestId", "action-pin-owner"],
          ["ownerId", OTHER_TENANT],
        ]),
      },
      {
        label: "extra key before request id",
        form: formWith([
          ["siteId", SITE],
          ["requestId", "action-extra-first"],
        ]),
      },
    ];

    for (const variant of variants) {
      const harness = actionHarness(database, fixture, job);
      const outcome = await requestManualResearchAssessmentAction(
        TENANT,
        job.id,
        variant.form,
        harness.deps,
      );
      expectFixedError(outcome, variant.label);
      expect(harness.calls.auth, variant.label).toEqual([TENANT]);
      expect(harness.calls.db, variant.label).toBe(0);
      expect(harness.calls.resolve, variant.label).toBe(0);
      expect(harness.calls.send, variant.label).toBe(0);
      expect(harness.sent, variant.label).toEqual([]);
    }
    expectNoAssessmentRuns(sqlite);
  });

  it("maps every rejected admission or DB/resolver failure to the one fixed safe error with no internal detail", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, OTHER_SITE);
    const fixture = loadFixture();
    const job = await createManualJob(database);
    const foreignJob = await createManualJob(database, OTHER_TENANT, OTHER_SITE);
    const secret = "SECRET_SERVICE_DETAIL_SHOULD_NOT_LEAK";
    const form = formWith([["requestId", "action-reject"]]);

    const cases: Array<{
      label: string;
      actionJobId: string;
      options: HarnessOptions;
      resolverCalls: number;
      dbCalls: number;
    }> = [
      {
        label: "missing assignment",
        actionJobId: job.id,
        options: { resolution: null },
        resolverCalls: 1,
        dbCalls: 1,
      },
      {
        label: "ambiguous assignment",
        actionJobId: job.id,
        options: { resolution: [candidateFor(fixture, job), candidateFor(fixture, job)] },
        resolverCalls: 1,
        dbCalls: 1,
      },
      {
        label: "resolver throws with secret",
        actionJobId: job.id,
        options: {
          resolution: async () => {
            throw new Error(secret);
          },
        },
        resolverCalls: 1,
        dbCalls: 1,
      },
      {
        label: "foreign job rejected",
        actionJobId: foreignJob.id,
        options: {},
        resolverCalls: 0,
        dbCalls: 1,
      },
      {
        label: "db factory throws with secret",
        actionJobId: job.id,
        options: {
          db: async () => {
            throw new Error(secret);
          },
        },
        resolverCalls: 0,
        dbCalls: 1,
      },
      {
        label: "admission DB read throws with secret",
        actionJobId: job.id,
        options: {
          db: async () =>
            ({
              prepare() {
                throw new Error(secret);
              },
              batch() {
                throw new Error(secret);
              },
            }) as unknown as D1Database,
        },
        resolverCalls: 0,
        dbCalls: 1,
      },
    ];

    for (const entry of cases) {
      const harness = actionHarness(database, fixture, job, entry.options);
      const outcome = await requestManualResearchAssessmentAction(
        TENANT,
        entry.actionJobId,
        form,
        harness.deps,
      );
      expectFixedError(outcome, entry.label);
      expect(harness.calls.db, entry.label).toBe(entry.dbCalls);
      expect(harness.calls.resolve, entry.label).toBe(entry.resolverCalls);
      expect(harness.calls.send, entry.label).toBe(0);
      expect(harness.sent, entry.label).toEqual([]);
      const wire = JSON.stringify(outcome);
      for (const forbidden of [
        secret,
        ASSIGNMENT_ID,
        TOPIC_IDENTITY,
        PROFILE_HASH,
        "assignment_missing",
        "assignment_ambiguous",
        "assignment_unavailable",
        "job_not_found",
        "admission_rejected",
      ]) {
        expect(wire, entry.label).not.toContain(forbidden);
      }
    }
    expectNoAssessmentRuns(sqlite);
  });

  it("maps dispatch failures and unconfirmed dispatch to the exact receipt redirect without exposing queue errors", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    const fixture = loadFixture();
    const secret = "QUEUE_SECRET_SHOULD_NOT_LEAK";

    const failedJob = await createManualJob(database);
    const failedHarness = actionHarness(database, fixture, failedJob, {
      send: async () => {
        throw new Error(secret);
      },
    });
    const failed = await requestManualResearchAssessmentAction(
      TENANT,
      failedJob.id,
      formWith([["requestId", "action-dispatch-failed"]]),
      failedHarness.deps,
    );
    expect(failed.kind).toBe("redirect");
    if (failed.kind !== "redirect") return;
    expect(Object.keys(failed).sort()).toEqual(["kind", "location"]);
    const failedExecutionId =
      new URL(failed.location, "https://platform.test").searchParams.get("assessment") ?? "";
    expect(failed.location).toBe(
      researchAssessmentReceiptHref(TENANT, failedJob.id, failedExecutionId),
    );
    const failedRecord = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      failedJob.id,
      failedExecutionId,
    );
    expect(failedRecord).toMatchObject({
      run: {
        id: failedExecutionId,
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
        reasonCode: "queue_unavailable",
        leaseOwner: null,
        leaseExpiresAt: null,
      },
      dispatch: null,
      result: null,
    });
    expect(
      await loadResearchAssessmentReceipt(database, TENANT, failedJob.id, failedExecutionId, () => NOW_MS),
    ).toEqual({
      state: "available",
      summary: {
        status: "dispatch_failed",
        title: "Not started",
        detail:
          "The Editorial research assessment could not be queued and was not run. No recommendation is available.",
      },
    });
    for (const forbidden of [
      secret,
      "queue_unavailable",
      "dispatch_failed",
      ASSIGNMENT_ID,
      PROFILE_HASH,
      TOPIC_IDENTITY,
    ]) {
      expect(JSON.stringify(failed)).not.toContain(forbidden);
    }

    const unconfirmedJob = await createManualJob(database);
    const begunMessages: ContentJobMessage[] = [];
    const unconfirmedHarness = actionHarness(database, fixture, unconfirmedJob, {
      send: async (message) => {
        begunMessages.push(message);
        const begun = await beginResearchAssessmentAttempt(
          database,
          {
            customerId: TENANT,
            jobId: unconfirmedJob.id,
            runId: message.executionId,
            leaseOwner: message.leaseOwner,
            attempt: 1,
            leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
          },
          () => NOW_MS,
        );
        expect(begun.state).toBe("started");
        throw new Error(secret);
      },
    });
    const unconfirmed = await requestManualResearchAssessmentAction(
      TENANT,
      unconfirmedJob.id,
      formWith([["requestId", "action-dispatch-unconfirmed"]]),
      unconfirmedHarness.deps,
    );
    expect(unconfirmed.kind).toBe("redirect");
    if (unconfirmed.kind !== "redirect") return;
    expect(begunMessages).toHaveLength(1);
    const unconfirmedExecutionId =
      new URL(unconfirmed.location, "https://platform.test").searchParams.get("assessment") ?? "";
    expect(unconfirmed.location).toBe(
      researchAssessmentReceiptHref(TENANT, unconfirmedJob.id, unconfirmedExecutionId),
    );
    expect(
      await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        unconfirmedJob.id,
        unconfirmedExecutionId,
      ),
    ).toMatchObject({
      run: {
        id: unconfirmedExecutionId,
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        leaseOwner: begunMessages[0]!.leaseOwner,
      },
      dispatch: {
        leaseOwner: begunMessages[0]!.leaseOwner,
        attempt: 1,
      },
      result: null,
    });
    expect(JSON.stringify(unconfirmed)).not.toContain(secret);
    expect(JSON.stringify(unconfirmed)).not.toContain("dispatch_unconfirmed");
  });

  it("stays an unregistered action boundary with no server-action directive and no runtime source importer", () => {
    const source = readFileSync(ACTION_SOURCE_PATH, "utf8");
    expect(source).not.toMatch(/^\s*["']use server["']\s*;?\s*$/m);
    expect(source).not.toMatch(/from\s+["'][^"']*\bactions(?:\.ts)?["']/);
    expect(source).not.toContain("next/navigation");
    expect(source).toContain("content-job-research-assessment-admission");

    const srcRoot = fileURLToPath(new URL("../src/", import.meta.url));
    const files: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = join(directory, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(srcRoot);
    const importers = files.filter(
      (file) =>
        file !== ACTION_SOURCE_PATH &&
        readFileSync(file, "utf8").includes("content-job-research-assessment-action"),
    );
    expect(importers).toEqual([]);
  });
});
