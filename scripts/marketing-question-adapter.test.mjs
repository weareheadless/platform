import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openWah } from "./marketing-question-adapter.mjs";

const bytes = await readFile(new URL("../docs/fixtures/marketing-question-v1.json", import.meta.url));
const fixture = JSON.parse(bytes);
const scope = fixture.scope;
const request = {
  question: "Q1",
  revision: 1,
  fact: "F1",
  baseRevision: 0,
  opportunity: "O1",
  opportunityRevision: 1,
  reason: "Can the business accept new bookings?",
};
const review = {
  opportunity: "O1",
  revision: 1,
  fact: "F1",
  factRevision: 1,
  event: "E1",
  state: "pending",
};
const opened = () => openWah(bytes);
const askBoth = (adapter) => {
  assert.equal(adapter.request(scope, "copywriter", request), "open");
  assert.equal(adapter.request(scope, "social_media_manager", request), "open");
};

test("openWah requires the exact pinned Buffer and starts unseeded in isolated memory", () => {
  assert.throws(() => openWah(Buffer.from(`${bytes} `)), /pinned marketing-question fixture/);
  assert.throws(() => openWah(bytes.toString("utf8")), /pinned marketing-question fixture/);
  const first = opened();
  const second = opened();
  assert.deepEqual(first.snapshot().questions, []);
  assert.deepEqual(first.snapshot().requests, []);
  assert.deepEqual(first.snapshot().events, {});
  assert.deepEqual(first.snapshot().reviews, []);
  first.request(scope, "copywriter", request);
  assert.deepEqual(second.snapshot().questions, []);
  first.close();
  assert.throws(() => first.snapshot(), /adapter is closed/);
  second.close();
});

test("request validates scope, role, and every pinned request revision/detail", () => {
  const adapter = opened();
  assert.throws(() => adapter.request({ ...scope, site: "S2" }, "copywriter", request), /scope/);
  assert.throws(() => adapter.request(scope, "website_specialist", request), /pinned requester/);
  assert.throws(() => adapter.request(scope, "copywriter", { ...request, opportunityRevision: 2 }), /pinned question/);
  assert.throws(() => adapter.request(scope, "copywriter", { ...request, reason: "similar words" }), /pinned question/);
  assert.deepEqual(adapter.snapshot().questions, []);
  adapter.close();
});

test("duplicate requester refs stay one shared question and return read-back source rows", () => {
  const adapter = opened();
  assert.equal(adapter.request(scope, "copywriter", request), "open");
  assert.equal(adapter.request(scope, "copywriter", request), "open");
  assert.equal(adapter.request(scope, "social_media_manager", request), "open");
  const state = adapter.snapshot();
  assert.equal(state.questions.length, 1);
  assert.deepEqual(state.requests, [
    { role: "copywriter", ...request },
    { role: "social_media_manager", ...request },
  ]);
  adapter.close();
});

test("all pinned event steps enforce order, preserve original payloads, and return cumulative revision/O1", () => {
  const adapter = opened();
  assert.throws(() => adapter.answer(scope, "E2", fixture.events.E2), /requires accepted E1/);
  assert.throws(() => adapter.answer(scope, "E3", fixture.events.E3), /requires accepted E2/);
  assert.throws(() => adapter.answer(scope, "E1", { ...fixture.events.E1, capacity: "full" }),
    /requires its original event first/);
  askBoth(adapter);
  assert.deepEqual(adapter.answer(scope, "E1", fixture.events.E1),
    { result: "accepted", factRevision: 1, O1: 1 });
  assert.deepEqual(adapter.answer(scope, "E1", fixture.events.E1),
    { result: "replay", factRevision: 1, O1: 1 });
  assert.deepEqual(adapter.answer(scope, "E1", { ...fixture.events.E1, capacity: "full" }),
    { result: "conflict", factRevision: 1, O1: 1 });
  assert.deepEqual(adapter.answer(scope, "E2", fixture.events.E2),
    { result: "accepted", factRevision: 2, O1: 2 });
  assert.deepEqual(adapter.answer(scope, "E3", fixture.events.E3),
    { result: "retained_stale", factRevision: 2, O1: 2 });
  const state = adapter.snapshot();
  assert.deepEqual(state.events, fixture.events);
  assert.deepEqual(state.actual.sourceEvents, ["E1", "E2"]);
  assert.deepEqual(state.actual.retainedStaleEvents, ["E3"]);
  assert.equal(adapter.request(scope, "copywriter", request), "known");
  adapter.close();
});

test("answer rejects foreign owner, scope, and changed non-E1 payloads", () => {
  const adapter = opened();
  askBoth(adapter);
  assert.throws(() => adapter.answer({ ...scope, owner: "A2" }, "E1", fixture.events.E1), /scope/);
  assert.throws(() => adapter.answer(scope, "E1", { ...fixture.events.E1, actor: "A2" }), /pinned event/);
  assert.throws(() => adapter.answer(scope, "E2", { ...fixture.events.E2, capacity: "available" }), /pinned event/);
  assert.throws(() => adapter.answer(scope, "E1", { ...fixture.events.E1, question: "Q2" }), /pinned event/);
  adapter.close();
});

test("review requires an accepted event and matching dependent revision; delayed E1 review is historical", () => {
  const adapter = opened();
  askBoth(adapter);
  assert.throws(() => adapter.recordReview(scope, review), /accepted fact revision/);
  adapter.answer(scope, "E1", fixture.events.E1);
  adapter.answer(scope, "E2", fixture.events.E2);
  assert.equal(adapter.recordReview(scope, review), "recorded");
  assert.equal(adapter.recordReview(scope, review), "replay");
  assert.deepEqual(adapter.snapshot().reviews, [review]);
  assert.equal(adapter.snapshot().actual.currentCapacity, "full");
  assert.equal(adapter.snapshot().actual.reconsiderations.O1, 2);
  adapter.close();
});

test("foreign, stale, and changed review identities are rejected without replacing the original", () => {
  const adapter = opened();
  askBoth(adapter);
  adapter.answer(scope, "E1", fixture.events.E1);
  adapter.answer(scope, "E2", fixture.events.E2);
  assert.throws(() => adapter.recordReview({ ...scope, project: "P2" }, review), /scope/);
  assert.throws(() => adapter.recordReview(scope, { ...review, fact: "F2" }), /dependency/);
  assert.throws(() => adapter.recordReview(scope, { ...review, factRevision: 2 }), /accepted fact revision/);
  assert.throws(() => adapter.recordReview(scope, { ...review, revision: 2 }), /active recommendation dependency/);
  assert.equal(adapter.recordReview(scope, review), "recorded");
  assert.equal(adapter.recordReview(scope, {
    state: "pending", event: "E1", factRevision: 1, fact: "F1", revision: 1, opportunity: "O1",
  }), "replay");
  assert.throws(() => adapter.recordReview(scope, { ...review, state: "reviewed" }), /Review shape|dependency/);
  assert.deepEqual(adapter.snapshot().reviews, [review]);
  adapter.close();
});

