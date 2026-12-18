import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  readContentJob,
  readContentJobRun,
  readContentJobRunForCustomer,
  readContentJobRuns,
  runContentJob,
  type ContentJobDeps,
  type ContentJobMessage,
  type ContentJobRun,
  type EditorialClient,
} from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { readOwnerContentContext } from "@/lib/content-job-context";
import { parseEditorialEvidenceSummary } from "@/lib/editorial-evidence";
import { HttpEditorialClient } from "@/lib/editorial-client";
import { HttpEvidenceProviderClient } from "@/lib/evidence-client";
import { CmsDestination, FakeProvider, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { TestD1, seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub } from "./fixtures/http-stub";

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/auth", () => ({ requireAccess: vi.fn(async () => ({ role: "operator", sub: "fixture-owner" })) }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  runContentJobNowAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  approveContentJobArtifactAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
  toggleContentJobScheduleAction: vi.fn(),
  rescheduleContentJobAction: vi.fn(),
  createWeeklyArticleDraftAction: vi.fn(),
  keepWaitingOnEditorialAction: vi.fn(),
}));

import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";

/**
 * Q1e proof: real producer HTTP bodies -> real executor -> closed and reopened SQLite file ->
 * customer-scoped owner reads and Jobs detail markup. No live service, queue or credential is used.
 */

const MIGRATIONS = fileURLToPath(new URL("../../../migrations/", import.meta.url));
const FIXTURE_DIR = new URL("./fixtures/quality-wire/", import.meta.url);
const MANIFEST_HASH = "sha256:2f83cc8d";
const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

type ProducerSample = {
  envelope: {
    requestId: string;
    tenant: string;
    evidence: Record<string, unknown>;
    [key: string]: unknown;
  };
  artifacts: Record<string, Record<string, unknown>>;
};

function loadFixture(filename: string): ProducerSample {
  return JSON.parse(readFileSync(new URL(filename, FIXTURE_DIR), "utf8")) as ProducerSample;
}

function manifestDocument() {
  return {
    schemaVersion: "manifest/1",
    id: "m_evidence_e2e",
    hash: MANIFEST_HASH,
    tenantId: "tenant-a",
    siteId: "fixture-site-crawl",
    purpose: "article",
    scope: { market: null, city: null, topics: [], languages: ["en"], window: null },
    pins: { context: {}, knowledge: null, crawl: [], research: [] },
    business: {},
    withdrawn: [],
    passages: [
      {
        passageId: "p_1",
        runId: null,
        sourceId: "src_1",
        kind: "crawl",
        url: "https://fixture.invalid/1",
        title: "The winter menu",
        publisher: "Fixture",
        publishedAt: null,
        fetchedAt: "2026-12-01T00:00:00Z",
        contentHash: "sha256:p1",
        language: "en",
        quote: "Soup is on the winter menu.",
        internalUseOnly: false,
      },
    ],
    conflicts: [],
    gaps: [],
    createdAt: "2026-12-08T00:00:00Z",
    expiresAt: "2027-01-07T00:00:00Z",
  };
}

function message(run: ContentJobRun): ContentJobMessage {
  return {
    kind: "content-job",
    version: 1,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    leaseOwner: run.leaseOwner ?? "",
  };
}

async function drive(database: import("@/lib/d1").D1Database, runId: string, deps: ContentJobDeps) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, FIXED_NOW);
  for (let index = 0; index < 6 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, FIXED_NOW);
  }
  return result;
}

function openReader(file: string): { sqlite: Database.Database; database: TestD1 } {
  const sqlite = new Database(file);
  sqlite.pragma("foreign_keys = ON");
  return { sqlite, database: new TestD1(sqlite) };
}

describe("persisted Editorial evidence through executor and reopened owner projection", () => {
  it("persists clean, partial, corrupt and legacy evidence without exposing raw data across customers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "content-job-evidence-"));
    const file = join(dir, "state.sqlite");
    let writer: Database.Database | null = null;
    let reader: Database.Database | null = null;
    try {
      writer = new Database(file);
      writer.pragma("foreign_keys = ON");
      for (const migration of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
        writer.exec(readFileSync(join(MIGRATIONS, migration), "utf8"));
      }
      seedTenant(writer, "tenant-a", "fixture-site");
      seedTenant(writer, "tenant-b", "fixture-site-b");
      writer
        .prepare("UPDATE bindings SET value = 'quality-wire-demo' WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'")
        .run();
      const database = new TestD1(writer);

      const partial = loadFixture("completed_with_gaps_partial_en.json");
      partial.envelope.evidence.credential = "SECRET_PARTIAL_CREDENTIAL";
      partial.envelope.evidence.note = "SECRET_PARTIAL_NOTE";

      const corrupt = loadFixture("completed_verified_en_es_419.json");
      const corruptEvidence = corrupt.envelope.evidence as {
        locales: Record<string, Record<string, unknown>>;
        [key: string]: unknown;
      };
      corruptEvidence.locales.en!.supported = 3;
      corruptEvidence.locales["es-419"]!.supported = 2;
      corruptEvidence.locales["fr-FR"] = { status: "supported", supported: 7, unassessed: 0, unsupported: 0 };
      corruptEvidence.credential = "SECRET_CORRUPT_CREDENTIAL";
      corruptEvidence.note = "SECRET_CORRUPT_NOTE";

      let current: ProducerSample | null = null;
      const stub = await startStub((request) => {
        if (request.method === "GET" && request.pathname === "/v1/research-runs") {
          return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
        }
        if (request.method === "POST" && request.pathname === "/v1/manifests") {
          return { status: 201, json: { id: "m_evidence_e2e", hash: MANIFEST_HASH } };
        }
        if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
          return { status: 200, json: manifestDocument() };
        }
        if (!current) return { status: 500, json: { error: "no producer sample selected" } };
        if (request.method === "POST" && request.pathname === "/v1/generations") {
          return {
            status: 202,
            json: {
              schemaVersion: "generation/1",
              requestId: current.envelope.requestId,
              tenant: current.envelope.tenant,
              state: "queued",
              outcome: null,
              artifactsAvailable: false,
              artifacts: [],
              evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
              evidenceSource: null,
              delivery: { state: "pending" },
              error: "",
              nextActions: ["wait", "cancel"],
            },
          };
        }
        if (
          request.method === "GET"
          && request.pathname === `/v1/generations/${encodeURIComponent(current.envelope.requestId)}`
        ) {
          return { status: 200, json: current.envelope };
        }
        const artifactPrefix = `/v1/posts/${encodeURIComponent(current.envelope.requestId)}/artifact/`;
        if (request.method === "GET" && request.pathname.startsWith(artifactPrefix)) {
          const locale = decodeURIComponent(request.pathname.slice(artifactPrefix.length));
          const artifact = current.artifacts[locale];
          return artifact ? { status: 200, json: artifact } : { status: 404, json: { error: "no artifact" } };
        }
        return { status: 501, json: { error: `unexpected ${request.method} ${request.pathname}` } };
      });
      other.push(stub);

      const provider = new HttpEvidenceProviderClient({
        settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
        ownerContext: (customerId) => readOwnerContentContext(database, customerId),
        timeoutMs: 1_000,
      });
      const editorial = new HttpEditorialClient({
        settings: async () => ({ baseUrl: stub.url, token: "editorial-token" }),
        ownerContext: (customerId) => readOwnerContentContext(database, customerId),
        timeoutMs: 1_000,
      });
      const destination = new CmsDestination();
      const deps: ContentJobDeps = {
        now: () => FIXED_NOW,
        destinationFor: async (customerId, target) =>
          (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
        mappingFor: (customerId, destinationRef) => readContentJobMapping(database, customerId, destinationRef),
        provider,
        editorial,
      };

      const cleanSample = loadFixture("completed_verified_en_es_419.json");
      const legacySample = loadFixture("completed_verified_en.json");
      const cases: { name: "clean" | "partial" | "corrupt" | "legacy"; sample: ProducerSample; locales: string[] }[] = [
        { name: "clean", sample: cleanSample, locales: ["en", "es-419"] },
        { name: "partial", sample: partial, locales: ["en"] },
        { name: "corrupt", sample: corrupt, locales: ["en", "es-419"] },
        { name: "legacy", sample: legacySample, locales: ["en"] },
      ];
      const runs: Record<string, { jobId: string; runId: string }> = {};
      for (const entry of cases) {
        current = entry.sample;
        const job = await createContentJob(
          database,
          {
            customerId: "tenant-a",
            contentKind: "article",
            instruction: `Write evidence case ${entry.name}`,
            subject: `Evidence ${entry.name}`,
            destinationRef: "fixture-site",
            locales: entry.locales,
            createdBy: "fixture-owner",
          },
          FIXED_NOW,
        );
        const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
          requestId: `request-evidence-${entry.name}`,
          now: FIXED_NOW,
        });
        const result = await drive(database, claimed!.run.id, deps);
        const expectedState = entry.name === "partial" || entry.name === "corrupt" ? "held" : "succeeded";
        expect(result.state, entry.name).toBe(expectedState);
        if (expectedState === "held") expect(result.run?.reasonCode, entry.name).toBe("artifact_unassessed");
        runs[entry.name] = { jobId: job.id, runId: claimed!.run.id };
      }

      // A pre-Q1e row has no persisted evidence JSON; it remains readable as unknown.
      writer
        .prepare("UPDATE content_job_runs SET editorial_evidence_json = NULL WHERE id = ?")
        .run(runs.legacy!.runId);
      writer.close();
      writer = null;

      const reopened = openReader(file);
      reader = reopened.sqlite;
      const readDb = reopened.database;
      state.database = readDb;

      const cleanRun = await readContentJobRunForCustomer(readDb, "tenant-a", runs.clean!.jobId, runs.clean!.runId);
      expect(cleanRun?.assessment).toBe("verified");
      expect(parseEditorialEvidenceSummary(cleanRun?.editorialEvidenceJson, ["en", "es-419"])).toEqual({
        aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
        locales: [
          { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
          { locale: "es-419", supported: 2, unassessed: 0, unsupported: 0 },
        ],
      });
      const cleanJob = await readContentJob(readDb, "tenant-a", runs.clean!.jobId);
      expect(cleanJob).not.toBeNull();
      expect(await readContentJobRuns(readDb, cleanJob!.id, { limit: 5 })).toHaveLength(1);

      const partialRun = await readContentJobRunForCustomer(readDb, "tenant-a", runs.partial!.jobId, runs.partial!.runId);
      expect(partialRun?.assessment).toBe("unassessed");
      expect(parseEditorialEvidenceSummary(partialRun?.editorialEvidenceJson, ["en"])).toEqual({
        aggregate: { supported: 0, unassessed: 1, unsupported: 0 },
        locales: [{ locale: "en", supported: 0, unassessed: 1, unsupported: 0 }],
        assessmentReason: "evidence_partial",
      });
      expect(partialRun?.editorialEvidenceJson).not.toContain("SECRET");
      expect(partialRun?.editorialEvidenceJson).not.toContain("The market softened");

      const corruptRun = await readContentJobRunForCustomer(readDb, "tenant-a", runs.corrupt!.jobId, runs.corrupt!.runId);
      expect(corruptRun?.assessment).toBe("unassessed");
      expect(parseEditorialEvidenceSummary(corruptRun?.editorialEvidenceJson, ["en", "es-419"])).toEqual({
        aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
        locales: [
          { locale: "en", supported: 3, unassessed: 0, unsupported: 0 },
          { locale: "es-419", supported: 2, unassessed: 0, unsupported: 0 },
        ],
        assessmentReason: "locale_evidence_incomplete",
      });
      for (const forbidden of ["SECRET", "sk-", "fr-FR", "status"]) {
        expect(corruptRun?.editorialEvidenceJson).not.toContain(forbidden);
      }

      const legacyRun = await readContentJobRunForCustomer(readDb, "tenant-a", runs.legacy!.jobId, runs.legacy!.runId);
      expect(legacyRun?.assessment).toBe("verified");
      expect(legacyRun?.editorialEvidenceJson).toBeNull();
      expect(parseEditorialEvidenceSummary(legacyRun?.editorialEvidenceJson, ["en"])).toBeNull();

      const renderFor = async (jobId: string) =>
        renderToStaticMarkup(
          await JobDetailPage({
            params: Promise.resolve({ customerId: "tenant-a", jobId }),
            searchParams: Promise.resolve({}),
          }),
        );

      const cleanHtml = await renderFor(runs.clean!.jobId);
      expect(cleanHtml).toContain("Aggregate: 4 supported · 0 unassessed · 0 unsupported");
      expect(cleanHtml).toContain("en: 2 supported · 0 unassessed · 0 unsupported");
      expect(cleanHtml).toContain("es-419: 2 supported · 0 unassessed · 0 unsupported");
      expect(cleanHtml).not.toContain("data-evidence-reason");

      const partialHtml = await renderFor(runs.partial!.jobId);
      expect(partialHtml).toContain("Aggregate: 0 supported · 1 unassessed · 0 unsupported");
      expect(partialHtml).toContain("en: 0 supported · 1 unassessed · 0 unsupported");
      expect(partialHtml).toContain('data-evidence-reason="evidence_partial"');
      expect(partialHtml).toContain("Some claims were left unassessed");
      expect(partialHtml).not.toContain("SECRET");

      const corruptHtml = await renderFor(runs.corrupt!.jobId);
      expect(corruptHtml).toContain("Aggregate: 4 supported · 0 unassessed · 0 unsupported");
      expect(corruptHtml).toContain("en: 3 supported · 0 unassessed · 0 unsupported");
      expect(corruptHtml).toContain("es-419: 2 supported · 0 unassessed · 0 unsupported");
      expect(corruptHtml).toContain('data-evidence-reason="locale_evidence_incomplete"');
      expect(corruptHtml).toContain("Per-locale evidence is incomplete for the requested languages");
      for (const forbidden of ["SECRET", "fr-FR", "sk-"]) expect(corruptHtml).not.toContain(forbidden);

      const legacyHtml = await renderFor(runs.legacy!.jobId);
      expect(legacyHtml).toContain("Evidence counts not recorded.");
      expect(legacyHtml).not.toContain("Aggregate:");

      for (const run of Object.values(runs)) {
        expect(await readContentJob(readDb, "tenant-b", run.jobId)).toBeNull();
        expect(await readContentJobRunForCustomer(readDb, "tenant-b", run.jobId, run.runId)).toBeNull();
      }
      await expect(
        JobDetailPage({
          params: Promise.resolve({ customerId: "tenant-b", jobId: runs.clean!.jobId }),
          searchParams: Promise.resolve({}),
        }),
      ).rejects.toThrow();
    } finally {
      if (writer) writer.close();
      if (reader) reader.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("evidence summary write boundary and migration compatibility", () => {
  it("drops a foreign locale injected by a typed double before writing the DB", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    const editorial: EditorialClient = (() => {
      const draft = {
        state: "settled" as const,
        postId: "post_foreign_locale_double",
        artifactHash: "sha256:foreign-locale",
        assessment: "verified" as const,
        outputs: [
          {
            locale: "en",
            title: "Double draft",
            body: "Readable double draft.",
            hash: "sha256:foreign-locale",
          },
        ],
        evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
        evidenceSummary: {
          aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
          locales: [
            { locale: "fr-FR", supported: 9, unassessed: 0, unsupported: 0 },
            { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
          ],
        },
      };
      return {
        async submit(input) {
          if (input.pinSubmission) {
            const pinned = await input.pinSubmission(input.mapping.editorialTenant, `fixture-digest:${input.generationKey}`);
            if (!pinned) {
              return { state: "held", postId: null, code: "submission_changed", detail: "The pinned Editorial request changed." };
            }
          }
          return {
            ...draft,
            outputs: [{ ...draft.outputs[0]!, locale: input.locales[0] ?? "en" }],
          };
        },
        async observe() {
          return draft;
        },
      };
    })();
    const destination = new CmsDestination();
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write from the typed double",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
      requestId: "foreign-locale-double",
      now: FIXED_NOW,
    });
    const deps: ContentJobDeps = {
      now: () => FIXED_NOW,
      destinationFor: async (customerId, target) =>
        (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
      mappingFor: (customerId, destinationRef) => readContentJobMapping(database, customerId, destinationRef),
      provider: new FakeProvider(),
      editorial,
    };
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("succeeded");

    const expected = {
      aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
      locales: [{ locale: "en", supported: 2, unassessed: 0, unsupported: 0 }],
    };
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(parseEditorialEvidenceSummary(stored.editorialEvidenceJson, ["en"])).toEqual(expected);
    expect(stored.editorialEvidenceJson).not.toContain("fr-FR");
    const raw = sqlite
      .prepare("SELECT editorial_evidence_json AS editorialEvidenceJson FROM content_job_runs WHERE id = ?")
      .get(claimed!.run.id) as { editorialEvidenceJson: string | null };
    expect(raw.editorialEvidenceJson).not.toBeNull();
    expect(raw.editorialEvidenceJson).not.toContain("fr-FR");
    expect(raw.editorialEvidenceJson).not.toContain('"supported":9');
    expect(JSON.parse(raw.editorialEvidenceJson!)).toEqual(expected);
  });

  it("upgrades a pre-0061 run row additively and keeps it readable as unknown", async () => {
    const migrationName = "0061_content_job_editorial_evidence.sql";
    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql") && name < migrationName).sort()) {
        sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
      }
      seedTenant(sqlite, "tenant-a", "fixture-site");
      const before = sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as { name: string }[];
      expect(before.some((column) => column.name === "editorial_evidence_json")).toBe(false);

      sqlite
        .prepare(
          `INSERT INTO content_jobs (id, customer_id, content_kind, instruction, destination_ref, created_by, created_at, updated_at)
           VALUES ('job_legacy_upgrade', 'tenant-a', 'article', 'Legacy run', 'fixture-site', 'fixture-owner',
             '2026-12-07T09:00:00Z', '2026-12-07T09:00:00Z')`,
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO content_job_runs
             (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
              generation_key, artifact_hash, assessment, created_at, updated_at)
           VALUES ('run_legacy_upgrade', 'job_legacy_upgrade', 1, '{}', 'manual:legacy-upgrade', 'manual',
             'draft_projected', 'succeeded', 'generation-key-legacy', 'sha256:legacy', 'verified',
             '2026-12-07T09:00:00Z', '2026-12-07T09:00:00Z')`,
        )
        .run();

      sqlite.exec(readFileSync(join(MIGRATIONS, migrationName), "utf8"));
      const after = sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as { name: string; type: string; notnull: number }[];
      expect(after.find((column) => column.name === "editorial_evidence_json")).toMatchObject({
        name: "editorial_evidence_json",
        type: "TEXT",
        notnull: 0,
      });

      const legacy = await readContentJobRun(new TestD1(sqlite), "run_legacy_upgrade");
      expect(legacy).toMatchObject({
        id: "run_legacy_upgrade",
        jobId: "job_legacy_upgrade",
        outcome: "succeeded",
        assessment: "verified",
        artifactHash: "sha256:legacy",
        editorialEvidenceJson: null,
      });
      expect(parseEditorialEvidenceSummary(legacy?.editorialEvidenceJson, ["en"])).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
