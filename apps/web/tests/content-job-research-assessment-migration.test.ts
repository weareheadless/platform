import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { readContentJobRun } from "@/lib/content-jobs";
import { TestD1, seedTenant } from "./fixtures/fake-d1";

const MIGRATIONS = fileURLToPath(new URL("../../../migrations/", import.meta.url));
const MIGRATION = "0062_content_job_research_assessment.sql";

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function apply(sqlite: Database.Database, files: string[]): void {
  for (const file of files) sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
}

function columns(sqlite: Database.Database): { name: string; type: string; notnull: number; dflt_value: unknown }[] {
  return sqlite.prepare("PRAGMA table_info(content_job_runs)").all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }[];
}

function triggers(sqlite: Database.Database): string[] {
  return (
    sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all() as { name: string }[]
  ).map((row) => row.name);
}

const INTENT_JSON = '{"schemaVersion":"platform-research-assessment-intent/1"}';
const DISPATCH_JSON =
  '{"schemaVersion":"platform-research-assessment-dispatch/1","leaseOwner":"owner-1","attempt":1,"leaseExpiresAt":"2027-04-05T10:15:00.000Z"}';
const RESULT_JSON =
  '{"schemaVersion":"platform-research-assessment-result/1","decision":"skip","reason":"skip_coverage_current"}';

describe("0062 content-job research-assessment migration", () => {
  it("applies the full numbered migration sequence to disposable SQLite with assessment columns and triggers", () => {
    const files = migrationFiles();
    expect(files).toContain("0061_content_job_editorial_evidence.sql");
    expect(files).toContain(MIGRATION);
    expect(files.indexOf(MIGRATION)).toBeGreaterThan(files.indexOf("0061_content_job_editorial_evidence.sql"));

    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      apply(sqlite, files);

      const assessmentColumns = columns(sqlite).filter((column) =>
        column.name.startsWith("research_assessment_"),
      );
      expect(assessmentColumns.map((column) => column.name)).toEqual([
        "research_assessment_intent_json",
        "research_assessment_dispatch_json",
        "research_assessment_result_json",
      ]);
      for (const column of assessmentColumns) {
        expect(column).toMatchObject({ type: "TEXT", notnull: 0, dflt_value: null });
      }
      expect(triggers(sqlite)).toEqual([
        "content_job_runs_research_assessment_dispatch_write_once",
        "content_job_runs_research_assessment_intent_immutable",
        "content_job_runs_research_assessment_result_write_once",
      ]);
    } finally {
      sqlite.close();
    }
  });

  it("upgrades a populated 0061 database without rewriting ordinary rows and enforces immutable/write-once guards", async () => {
    const files = migrationFiles();
    const before = files.filter((file) => file < MIGRATION);
    expect(before.at(-1)).toBe("0061_content_job_editorial_evidence.sql");

    const sqlite = new Database(":memory:");
    try {
      sqlite.pragma("foreign_keys = ON");
      apply(sqlite, before);
      expect(columns(sqlite).some((column) => column.name.startsWith("research_assessment_"))).toBe(false);
      expect(triggers(sqlite)).toEqual([]);

      seedTenant(sqlite, "tenant-a", "fixture-site");
      sqlite
        .prepare(
          `INSERT INTO content_jobs (id, customer_id, content_kind, instruction, destination_ref, created_by, created_at, updated_at)
           VALUES ('job_legacy_upgrade', 'tenant-a', 'article', 'Legacy ordinary row', 'fixture-site', 'fixture-owner',
             '2026-12-07T09:00:00Z', '2026-12-07T09:00:00Z')`,
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO content_job_runs
             (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
              reason_code, reason_detail, attempt, generation_key, artifact_hash, assessment,
              approval_hash, approval_actor, external_entry_id, external_revision, delivery_receipt,
              editorial_evidence_json, created_at, updated_at, finished_at)
           VALUES ('run_legacy_upgrade', 'job_legacy_upgrade', 1, '{}', 'manual:legacy-upgrade', 'manual',
             'delivered', 'succeeded', NULL, 'Ordinary completed run.', 2, 'generation-key-legacy',
             'sha256:legacy', 'verified', 'sha256:approval', 'fixture-owner', 'entry-1', 'rev-1',
             '{"delivered":true}', '{"aggregate":{"supported":2,"unassessed":0,"unsupported":0}}',
             '2026-12-07T09:00:00Z', '2026-12-07T09:10:00Z', '2026-12-07T09:10:00Z')`,
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO content_job_runs
             (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
              attempt, generation_key, created_at, updated_at)
           VALUES ('run_legacy_held', 'job_legacy_upgrade', 1, '{}', 'manual:legacy-held', 'manual',
             'held', 'held', 1, 'generation-key-held', '2026-12-07T10:00:00Z', '2026-12-07T10:00:00Z')`,
        )
        .run();

      const beforeColumnNames = columns(sqlite).map((column) => column.name);
      const quoted = beforeColumnNames.map((name) => `"${name}"`).join(", ");
      const rowsBefore = sqlite
        .prepare(`SELECT ${quoted} FROM content_job_runs ORDER BY id`)
        .all();

      sqlite.exec(readFileSync(join(MIGRATIONS, MIGRATION), "utf8"));

      const afterColumns = columns(sqlite);
      for (const name of [
        "research_assessment_intent_json",
        "research_assessment_dispatch_json",
        "research_assessment_result_json",
      ]) {
        expect(afterColumns.find((column) => column.name === name)).toMatchObject({
          name,
          type: "TEXT",
          notnull: 0,
          dflt_value: null,
        });
      }
      expect(triggers(sqlite)).toEqual([
        "content_job_runs_research_assessment_dispatch_write_once",
        "content_job_runs_research_assessment_intent_immutable",
        "content_job_runs_research_assessment_result_write_once",
      ]);

      expect(sqlite.prepare(`SELECT ${quoted} FROM content_job_runs ORDER BY id`).all()).toEqual(
        rowsBefore,
      );
      expect(
        sqlite
          .prepare(
            `SELECT id, research_assessment_intent_json AS intentJson,
                    research_assessment_dispatch_json AS dispatchJson,
                    research_assessment_result_json AS resultJson
               FROM content_job_runs ORDER BY id`,
          )
          .all(),
      ).toEqual([
        { id: "run_legacy_held", intentJson: null, dispatchJson: null, resultJson: null },
        { id: "run_legacy_upgrade", intentJson: null, dispatchJson: null, resultJson: null },
      ]);

      const legacy = await readContentJobRun(new TestD1(sqlite), "run_legacy_upgrade");
      expect(legacy).toMatchObject({
        id: "run_legacy_upgrade",
        outcome: "succeeded",
        stage: "delivered",
        assessment: "verified",
        artifactHash: "sha256:legacy",
        editorialEvidenceJson: '{"aggregate":{"supported":2,"unassessed":0,"unsupported":0}}',
      });

      // Existing ordinary rows keep working and cannot receive assessment metadata by UPDATE.
      sqlite
        .prepare("UPDATE content_job_runs SET reason_detail = ? WHERE id = ?")
        .run("Ordinary update after 0062.", "run_legacy_upgrade");
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_intent_json = ? WHERE id = ?")
          .run(INTENT_JSON, "run_legacy_upgrade"),
      ).toThrow(/research_assessment_intent_immutable/);

      // A new assessment row writes its intent at INSERT; later changes are rejected.
      sqlite
        .prepare(
          `INSERT INTO content_job_runs
             (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
              attempt, generation_key, created_at, updated_at, research_assessment_intent_json)
           VALUES ('run_assessment_guard', 'job_legacy_upgrade', 1, '{}', 'research_assessment:guard',
             'manual', 'research_assessment_claimed', 'running', 1, 'generation-key-guard',
             '2026-12-07T11:00:00Z', '2026-12-07T11:00:00Z', ?)`,
        )
        .run(INTENT_JSON);
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_intent_json = ? WHERE id = ?")
          .run('{"tampered":true}', "run_assessment_guard"),
      ).toThrow(/research_assessment_intent_immutable/);
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_intent_json = NULL WHERE id = ?")
          .run("run_assessment_guard"),
      ).toThrow(/research_assessment_intent_immutable/);

      // Dispatch metadata is written once from NULL and cannot change afterwards.
      sqlite
        .prepare("UPDATE content_job_runs SET research_assessment_dispatch_json = ? WHERE id = ?")
        .run(DISPATCH_JSON, "run_assessment_guard");
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_dispatch_json = ? WHERE id = ?")
          .run('{"tampered":true}', "run_assessment_guard"),
      ).toThrow(/research_assessment_dispatch_immutable/);
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_dispatch_json = NULL WHERE id = ?")
          .run("run_assessment_guard"),
      ).toThrow(/research_assessment_dispatch_immutable/);

      // Result metadata is recorded once from NULL and cannot change afterwards.
      sqlite
        .prepare("UPDATE content_job_runs SET research_assessment_result_json = ? WHERE id = ?")
        .run(RESULT_JSON, "run_assessment_guard");
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_result_json = ? WHERE id = ?")
          .run('{"tampered":true}', "run_assessment_guard"),
      ).toThrow(/research_assessment_result_immutable/);
      expect(() =>
        sqlite
          .prepare("UPDATE content_job_runs SET research_assessment_result_json = NULL WHERE id = ?")
          .run("run_assessment_guard"),
      ).toThrow(/research_assessment_result_immutable/);

      expect(
        sqlite
          .prepare(
            `SELECT research_assessment_intent_json AS intentJson,
                    research_assessment_dispatch_json AS dispatchJson,
                    research_assessment_result_json AS resultJson
               FROM content_job_runs WHERE id = ?`,
          )
          .get("run_assessment_guard"),
      ).toEqual({ intentJson: INTENT_JSON, dispatchJson: DISPATCH_JSON, resultJson: RESULT_JSON });
    } finally {
      sqlite.close();
    }
  });
});
