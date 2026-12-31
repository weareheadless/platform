import { readFileSync, readdirSync } from "node:fs";
import Database from "better-sqlite3";
import { expect, it } from "vitest";

const migrations = new URL("../../../migrations/", import.meta.url);
const migration = "0096_idea_runs_held.sql";

it("admits held idea runs without changing existing rows, ordering, steps, or indexes", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql") && name < migration).sort()) {
      db.exec(readFileSync(new URL(file, migrations), "utf8"));
    }

    const timestamp = "2026-12-20T12:00:00Z";
    db.prepare(`
      INSERT INTO idea_runs (rowid, id, customer_id, site_id, opportunity_id, title, verdict,
                            reason, instruction, message_id, model, created_at, question,
                            status, verification, corrections)
      VALUES (24, 'run-a', 'customer', 'site', 'idea', 'Current', 'adapted',
              'reason', 'instruction', 'message', 'model', ?, 'question',
              'corrected', 'verified text', 1),
             (5, 'run-z', 'customer', 'site', 'idea', 'Earlier', 'refused',
              NULL, NULL, NULL, NULL, ?, NULL, NULL, NULL, 0)
    `).run(timestamp, timestamp);
    db.prepare(`
      INSERT INTO autopilot_steps (id, run_id, customer_id, site_id, kind, detail, created_at)
      VALUES ('step-sent', 'run-a', 'customer', 'site', 'sent', 'Sent instruction', ?),
             ('step-checked', 'run-a', 'customer', 'site', 'checked', 'Checked result', ?),
             ('step-settled', 'run-z', 'customer', 'site', 'settled', 'No change sent', ?)
    `).run(timestamp, timestamp, timestamp);

    const insertRun = (verdict: string) => db.prepare(`
      INSERT INTO idea_runs (id, customer_id, site_id, opportunity_id, title, verdict, question)
      VALUES ('new-run', 'customer', 'site', 'idea', 'New', ?, 'Which hours apply?')
    `).run(verdict);
    const readRuns = () => db.prepare(`
      SELECT rowid, * FROM idea_runs
      WHERE customer_id = 'customer' AND opportunity_id = 'idea' AND site_id = 'site'
      ORDER BY created_at DESC, rowid DESC
    `).all();
    const readSteps = () => db.prepare(`
      SELECT steps.rowid, steps.* FROM autopilot_steps AS steps
      JOIN idea_runs AS runs ON runs.id = steps.run_id
      ORDER BY steps.created_at, steps.rowid
    `).all();
    const readIndexes = () => db.prepare(`
      SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'idea_runs' AND sql IS NOT NULL
      ORDER BY name
    `).all();

    expect(() => insertRun("held")).toThrow(/CHECK constraint failed/);
    const runs = readRuns();
    const steps = readSteps();
    const indexes = readIndexes();
    const columns = db.pragma("table_info(idea_runs)");
    expect(runs).toMatchObject([{ id: "run-a", rowid: 24 }, { id: "run-z", rowid: 5 }]);
    expect(steps).toHaveLength(3);
    expect(indexes).toMatchObject([{ name: "idea_runs_idea" }, { name: "idea_runs_site" }]);

    db.exec(readFileSync(new URL(migration, migrations), "utf8"));

    expect(readRuns()).toEqual(runs);
    expect(readSteps()).toEqual(steps);
    expect(readIndexes()).toEqual(indexes);
    expect(db.pragma("table_info(idea_runs)")).toEqual(columns);
    expect(() => insertRun("invalid")).toThrow(/CHECK constraint failed/);
    insertRun("held");
    expect(db.prepare("SELECT verdict, question, corrections, created_at FROM idea_runs WHERE id = 'new-run'").get())
      .toEqual({
        verdict: "held",
        question: "Which hours apply?",
        corrections: 0,
        created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      });
  } finally {
    db.close();
  }
});
