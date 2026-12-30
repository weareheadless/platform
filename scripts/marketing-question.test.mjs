import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createReplay, replayFixture } from "./marketing-question.mjs";

const fixtureBytes = await readFile(new URL("../docs/fixtures/marketing-question-v1.json", import.meta.url));
const fixture = JSON.parse(fixtureBytes);

test("CLI accepts only the pinned raw fixture and emits one JSON object", () => {
  const run = spawnSync(process.execPath, ["scripts/marketing-question.mjs"], {
    input: fixtureBytes,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim().split("\n").length, 1);
  const output = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(output), ["fixture", "scope", "initial", "events", "steps", "actual"]);
  assert.deepEqual(output.events, fixture.events);
  assert.deepEqual(output.steps.map(({ actual }) => actual), fixture.steps.map(({ expect }) => expect));
  assert.deepEqual(output.actual, {
    ownerQuestions: 1,
    requestingRoles: 2,
    sourceEvents: ["E1", "E2"],
    retainedStaleEvents: ["E3"],
    currentCapacity: "full",
    reconsiderations: { O1: 2, O2: 0 },
    unchangedSites: ["S2", "S3"],
    planRevision: 1,
    authorizations: 0,
    jobsCreated: 0,
    sends: 0,
    publications: 0,
  });
});

test("CLI rejects byte-different fixture input closed", () => {
  const changed = Buffer.from(fixtureBytes.toString("utf8").replace('"synthetic": true', '"synthetic":  false'));
  const run = spawnSync(process.execPath, ["scripts/marketing-question.mjs"], { input: changed, encoding: "utf8" });
  assert.notEqual(run.status, 0);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /pinned marketing-question fixture/);
});

test("answer replay is identity-bound and changed payload conflicts without rewriting history", () => {
  const replay = createReplay(fixture);
  const payload = fixture.events.E1;
  const first = replay.accept({ retryId: "E1", payload });
  assert.deepEqual(first, { result: "accepted", factRevision: 1 });
  assert.deepEqual(replay.accept({ retryId: "E1", payload }), { result: "replay", factRevision: 1 });
  assert.deepEqual(replay.accept({ retryId: "E1", payload: { ...payload, capacity: "full" } }),
    { result: "conflict", factRevision: 1 });
  assert.equal(replay.actual().currentCapacity, "available");
  assert.equal(replay.actual().reconsiderations.O1, 1);
});

test("rejected scope, foreign owner, and wrong question roll back all event writes", () => {
  const replay = createReplay(fixture);
  const event = fixture.events.E1;
  assert.throws(() => replay.accept({
    scope: { ...fixture.scope, site: fixture.siblingSite }, retryId: "sibling", payload: event,
  }), /scope is absent/);
  assert.throws(() => replay.accept({
    scope: fixture.control, retryId: "foreign", payload: { ...event, actor: fixture.control.owner },
  }), /scope is absent/);
  assert.throws(() => replay.accept({
    retryId: "foreign-owner", payload: { ...event, actor: "A2" },
  }), /not the business owner/);
  assert.throws(() => replay.accept({
    retryId: "wrong-question", payload: { ...event, question: "Q-foreign" },
  }), /wrong question/);
  assert.equal(replay.database.prepare("SELECT COUNT(*) AS n FROM events").get().n, 0);
  assert.equal(replay.database.prepare("SELECT revision FROM facts WHERE business='B1' AND id='F1'").get().revision, 0);
});

test("stale reply is retained, and a revision change creates one reconsideration per dependent opportunity", () => {
  const replay = createReplay(fixture);
  assert.deepEqual(replay.accept({ retryId: "E1", payload: fixture.events.E1 }),
    { result: "accepted", factRevision: 1 });
  assert.deepEqual(replay.accept({ retryId: "E2", payload: fixture.events.E2 }),
    { result: "accepted", factRevision: 2 });
  assert.deepEqual(replay.accept({ retryId: "E3", payload: fixture.events.E3 }),
    { result: "retained_stale", factRevision: 2 });
  assert.deepEqual(replay.accept({ retryId: "E3", payload: fixture.events.E3 }),
    { result: "replay", factRevision: 2 });
  assert.deepEqual(replay.actual().sourceEvents, ["E1", "E2"]);
  assert.deepEqual(replay.actual().retainedStaleEvents, ["E3"]);
  assert.deepEqual(replay.actual().reconsiderations, { O1: 2, O2: 0 });
});

test("parallel reviewers share one question and repeated handoff uses the same durable event identity", async () => {
  const replay = createReplay(fixture);
  const results = await Promise.all(Array.from({ length: 8 }, () => Promise.resolve(
    replay.accept({ retryId: "E1", payload: fixture.events.E1 }),
  )));
  assert.equal(results.filter((result) => result.result === "accepted").length, 1);
  assert.equal(results.filter((result) => result.result === "replay").length, 7);
  assert.equal(replay.database.prepare("SELECT COUNT(*) AS n FROM questions").get().n, 1);
  assert.equal(replay.database.prepare("SELECT COUNT(*) AS n FROM requests").get().n, 2);
  assert.equal(replay.actual().reconsiderations.O1, 1);
});

test("malformed event fails within transaction and leaves no partial fact or reconsideration", () => {
  const replay = createReplay(fixture);
  assert.throws(() => replay.accept({
    retryId: "bad", payload: { ...fixture.events.E1, capacity: undefined },
  }));
  assert.equal(replay.database.prepare("SELECT revision FROM facts WHERE business='B1' AND id='F1'").get().revision, 0);
  assert.equal(replay.database.prepare("SELECT COUNT(*) AS n FROM reconsiderations").get().n, 0);
});

test("separate source references do not deduplicate by similar wording", () => {
  const replay = createReplay(fixture);
  replay.database.prepare(`INSERT INTO questions
    (business,project,site,id,revision,fact,base_revision,opportunity,reason)
    VALUES ('B1','P1','S1','Q2',1,'F1',0,'O1','Can the business take additional bookings?')`).run();
  replay.database.prepare(`INSERT INTO requests
    (business,project,site,question,question_revision,fact,base_revision,opportunity,opportunity_revision,reason,role)
    VALUES ('B1','P1','S1','Q2',1,'F1',0,'O1',1,'Can the business take additional bookings?','website_specialist')`).run();
  assert.equal(replay.database.prepare("SELECT COUNT(*) AS n FROM questions WHERE business='B1'").get().n, 2);
});
