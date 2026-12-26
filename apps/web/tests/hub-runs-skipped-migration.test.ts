import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";

describe("hub_runs skipped migration", () => {
  it("preserves rows and the idempotency key while admitting only skipped as a new status", () => {
    const db = new Database(":memory:");
    const root = new URL("../../../migrations/", import.meta.url);
    db.exec(readFileSync(new URL("0018_hub_runs.sql", root), "utf8"));
    db.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status) VALUES (?,?,?,?,?,?)")
      .run("old", "site", "form.submitted", "ref", "mail.deliver", "sent");
    db.exec(readFileSync(new URL("0076_hub_runs_skipped.sql", root), "utf8"));
    expect(db.prepare("SELECT id,status FROM hub_runs").get()).toEqual({ id: "old", status: "sent" });
    db.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status) VALUES (?,?,?,?,?,?)")
      .run("skip", "site", "form.submitted", "ref", "mail.deliver:ack", "skipped");
    expect(() => db.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status) VALUES (?,?,?,?,?,?)")
      .run("bad", "site", "form.submitted", "other", "mail.deliver", "other")).toThrow();
    expect(() => db.prepare("INSERT INTO hub_runs (id,site_id,event_type,ref,ability,status) VALUES (?,?,?,?,?,?)")
      .run("duplicate", "site", "form.submitted", "ref", "mail.deliver", "queued")).toThrow();
    db.close();
  });
});
