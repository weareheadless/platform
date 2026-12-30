import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DEFAULT_PLAN,
  approveArtifact,
  acceptPlanDecision,
  changeCapacity,
  claimAssignment,
  confirmDelivery,
  dispatchAssignment,
  editDraft,
  prepareAssignment,
  recoverDelivery,
  revokeApproval,
  runPlanProof,
  setupPlanSimulation,
  startFollowup,
} from "./marketing-plan.mjs";

const ARTICLE = "A-O1-article-r2";
const WEBSITE = "A-O1-website-r2";
const SOCIAL = "A-O1-social-r2";
const SCOPE = { business: "B1", project: "P1", site: "S1", owner: "A1" };
const NOW = "2027-01-30T09:00:00.000Z";

function fixture() {
  const database = new DatabaseSync(":memory:");
  setupPlanSimulation(database, { now: NOW });
  return database;
}

function prepare(database, id = ARTICLE, now = NOW) {
  return prepareAssignment(database, SCOPE, id, `prepare-${id}`, now);
}

function approve(database, id = ARTICLE, approvalId = `AP-${id}`, at = "2027-02-01T00:00:00.000Z") {
  const row = database.prepare("SELECT * FROM assignments WHERE id=?").get(id);
  const deliveryAction = id === ARTICLE ? "publish_article" : "publish_website_code";
  const artifactApprovalId = `AA-${id}`;
  approveArtifact(database, SCOPE, {
    assignmentId: id, approvalId: artifactApprovalId, owner: SCOPE.owner,
    planRevision: 2, recommendationRevision: 2, artifactRevision: row.artifact_revision,
    action: deliveryAction, destination: row.destination, destinationRevision: row.destination_revision,
  }, new Date(Date.parse(at) - 60_000).toISOString());
  return confirmDelivery(database, SCOPE, {
    assignmentId: id,
    approvalId,
    artifactApprovalId,
    owner: SCOPE.owner,
    planRevision: 2,
    recommendationRevision: 2,
    artifactRevision: row.artifact_revision,
    action: deliveryAction,
    destination: row.destination,
    destinationRevision: row.destination_revision,
    expires: "2027-05-31T00:00:00.000Z",
  }, at);
}

function close(database) {
  database.close();
}

test("runPlanProof reports requested plan, assignment channels, counts and mature strict evidence", () => {
  const result = runPlanProof();
  assert.equal(result.contract, "marketing-plan/1");
  assert.deepEqual(result.scope, SCOPE);
  assert.equal(result.plan.revision, 2);
  assert.equal(result.plan.opportunity, "O1");
  assert.equal(result.plan.recommendationRevision, 2);
  assert.equal(result.plan.proposalIndex, 0);
  assert.equal(typeof result.plan.objective, "string");
  assert.equal(result.plan.metric, "qualifiedLeads");
  assert.equal(result.plan.unit, "count");
  assert.deepEqual(result.assignments.map(({ channel }) => channel).sort(), ["article", "social", "website"]);
  assert.deepEqual(result.actual, {
    planRevision: 2,
    decisions: 1,
    preparationGrants: 2,
    preparations: 2,
    preparationAttempts: 4,
    jobsCreated: 2,
    socialJobs: 0,
    destinationEffects: 1,
    verifiedDeliveries: 1,
    followups: 1,
    heldAssignments: 0,
  });
  const after = result.evidence.observation.data.after;
  const followup = result.transitions.find((row) => row.to === "followup_started").at;
  assert.ok(Date.parse(result.now) >= Date.parse(after.end));
  assert.ok(Date.parse(followup) >= Date.parse(after.end));
  assert.equal(result.evidence.baseline.data.target.assignment, ARTICLE);
  assert.equal(result.evidence.baseline.data.target.action, "publish_article");
  assert.equal(result.evidence.delivery.data.target.artifactRevision,
    result.evidence.baseline.data.target.artifactRevision);
  assert.equal(result.evidence.observation.data.after.value, 15);
  assert.equal(result.missingEvidence.observation.data.after.value, null);
  assert.ok(result.missingEvidence.observation.data.after.missingReason);
  const missingWithKnownValue = structuredClone(result.missingEvidence.observation.data);
  missingWithKnownValue.after.value = 15;
  delete missingWithKnownValue.after.missingReason;
  assert.deepEqual(
    missingWithKnownValue,
    result.evidence.observation.data,
  );
});

test("setup accepts only the synthetic plan and two distinct preparation permissions", () => {
  const database = new DatabaseSync(":memory:");
  assert.throws(() => setupPlanSimulation(database, { now: "2027-02-30T00:00:00.000Z" }), /Invalid controlled time/);
  assert.throws(() => setupPlanSimulation(database, { now: NOW, plan: { ...DEFAULT_PLAN, revision: 9 } }),
    /pinned plan/);
  close(database);
});

test("preparation attempts are idempotent per assignment and do not create another job", () => {
  const database = fixture();
  assert.equal(prepare(database).result, "prepared");
  assert.equal(prepareAssignment(database, SCOPE, ARTICLE, "prepare-retry", NOW).result, "replay");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM preparations").get().count, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM jobs").get().count, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM preparation_attempts").get().count, 2);
  close(database);
});

test("owner decision uses expected plan/context CAS and rejects a competing decision", () => {
  const database = fixture();
  assert.throws(() => acceptPlanDecision(database, {
    id: "D3", owner: "A1", expectedContextRevision: 1, expectedPlanRevision: 1,
    nextPlanRevision: 2, opportunity: "O1", recommendationRevision: 2, proposalIndex: 1,
    reason: "losing CAS", dissent: [], commitments: [],
  }, NOW), /CAS/);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM decisions").get().count, 1);
  assert.throws(() => acceptPlanDecision(database, {
    id: "D3", owner: "A1", expectedContextRevision: 1, expectedPlanRevision: 2,
    nextPlanRevision: 3, opportunity: "O1", recommendationRevision: 2, proposalIndex: 0,
    reason: "stale recommendation", dissent: [], commitments: [],
  }, "2027-02-01T00:00:00.000Z"), /authorized owner recommendation/);
  close(database);
});

test("stale approval independently fails at claim and dispatch", () => {
  const claimDb = fixture();
  prepare(claimDb);
  approve(claimDb);
  revokeApproval(claimDb, `AP-${ARTICLE}`);
  assert.throws(() => claimAssignment(claimDb, SCOPE, ARTICLE, `AP-${ARTICLE}`, "claim-stale",
    "2027-03-01T00:00:00.000Z"), /Approval/);
  assert.equal(claimDb.prepare("SELECT status FROM assignments WHERE id=?").get(ARTICLE).status, "approved");
  close(claimDb);

  const dispatchDb = fixture();
  prepare(dispatchDb);
  approve(dispatchDb);
  claimAssignment(dispatchDb, SCOPE, ARTICLE, `AP-${ARTICLE}`, "claim-then-revoke", "2027-03-01T00:00:00.000Z");
  revokeApproval(dispatchDb, `AP-${ARTICLE}`);
  assert.throws(() => dispatchAssignment(dispatchDb, SCOPE, ARTICLE, `AP-${ARTICLE}`,
    "claim-then-revoke", "2027-03-01T00:01:00.000Z", "accept-lost-response"), /Approval/);
  assert.equal(dispatchDb.prepare("SELECT COUNT(*) AS count FROM destination_effects").get().count, 0);
  close(dispatchDb);
});

test("claim and dispatch enforce chronology and dispatch is bound to its claimed permission", () => {
  const database = fixture();
  prepare(database);
  approve(database);
  assert.throws(() => claimAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "too-early",
    "2027-01-30T10:59:00.000Z"), /predates/);
  const row = database.prepare("SELECT * FROM assignments WHERE id=?").get(ARTICLE);
  confirmDelivery(database, SCOPE, {
    assignmentId: ARTICLE, approvalId: "AP-SECOND", artifactApprovalId: `AA-${ARTICLE}`,
    owner: SCOPE.owner, planRevision: 2, recommendationRevision: 2,
    artifactRevision: row.artifact_revision, action: "publish_article",
    destination: row.destination, destinationRevision: row.destination_revision,
    expires: "2027-05-31T00:00:00.000Z",
  }, "2027-02-01T00:01:00.000Z");
  claimAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "bound-claim", "2027-02-02T00:00:00.000Z");
  assert.throws(() => dispatchAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "bound-claim",
    "2027-02-01T23:59:00.000Z", "accept-lost-response"), /predates claim/);
  assert.throws(() => dispatchAssignment(database, SCOPE, ARTICLE, "AP-SECOND", "bound-claim",
    "2027-02-01T00:02:00.000Z", "accept-lost-response"), /bound to another approval/);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM destination_effects").get().count, 0);
  close(database);
});

test("approval expiry compares instants rather than timezone-formatted strings", () => {
  const database = fixture();
  prepare(database);
  approve(database);
  database.prepare("UPDATE delivery_approvals SET expires=? WHERE id=?")
    .run("2027-02-01T01:00:00+01:00", `AP-${ARTICLE}`);
  assert.throws(() => claimAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "expires-at-claim",
    "2027-02-01T00:00:00.000Z"), /Approval/);
  assert.equal(database.prepare("SELECT status FROM assignments WHERE id=?").get(ARTICLE).status, "approved");
  close(database);
});

test("changed draft and wrong destination confirmation cannot be approved", () => {
  const database = fixture();
  prepare(database);
  const row = database.prepare("SELECT * FROM assignments WHERE id=?").get(ARTICLE);
  const artifactApproval = {
    assignmentId: ARTICLE, approvalId: `AA-${ARTICLE}`, owner: SCOPE.owner,
    planRevision: 2, recommendationRevision: 2, artifactRevision: row.artifact_revision,
    action: "publish_article", destination: row.destination, destinationRevision: row.destination_revision,
  };
  const confirmation = {
    assignmentId: ARTICLE, approvalId: `AP-${ARTICLE}`, owner: SCOPE.owner,
    artifactApprovalId: artifactApproval.approvalId,
    planRevision: 2, recommendationRevision: 2, artifactRevision: row.artifact_revision,
    action: artifactApproval.action, destination: row.destination, destinationRevision: row.destination_revision,
    expires: "2027-05-31T00:00:00.000Z",
  };
  assert.throws(() => confirmDelivery(database, SCOPE, confirmation, NOW), /requires approval/);
  approveArtifact(database, SCOPE, artifactApproval, "2027-01-31T00:00:00.000Z");
  assert.throws(() => confirmDelivery(database, SCOPE, { ...confirmation, destination: "wrong-site" },
    "2027-02-01T00:00:00.000Z"), /target changed|requires approval/);
  editDraft(database, ARTICLE, "article-draft-r2");
  assert.throws(() => confirmDelivery(database, SCOPE, confirmation, "2027-02-01T00:00:00.000Z"),
    /superseded|changed draft|requires approval/);
  close(database);
});

test("capacity changes hold only dependent pending work; unrelated commitment continues", () => {
  const database = fixture();
  const before = prepare(database, ARTICLE);
  const changed = changeCapacity(database, "full", "2027-02-01T00:00:00.000Z");
  assert.deepEqual(changed.held.sort(), [ARTICLE, WEBSITE].sort());
  assert.equal(database.prepare("SELECT status FROM assignments WHERE id=?").get(ARTICLE).status, "held");
  assert.equal(database.prepare("SELECT status FROM assignments WHERE id=?").get(WEBSITE).status, "held");
  assert.equal(database.prepare("SELECT status FROM assignments WHERE id=?").get(SOCIAL).status, "proposed");
  assert.equal(database.prepare("SELECT status FROM commitments WHERE id='O1-unrelated'").get().status, "pending");
  assert.equal(database.prepare("SELECT status FROM commitments WHERE id='C-O2'").get().status, "pending");
  assert.throws(() => prepare(database, WEBSITE), /eligible|stale/);
  assert.equal(before.result, "prepared");
  close(database);
});

test("uncertain delivery recovery verifies by exact readback and never re-dispatches", () => {
  const database = fixture();
  prepare(database);
  approve(database);
  claimAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "delivery-uncertain", "2027-02-02T00:00:00.000Z");
  assert.deepEqual(dispatchAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "delivery-uncertain",
    "2027-02-02T00:01:00.000Z", "accept-lost-response"), { result: "uncertain", receipt: null });
  assert.deepEqual(recoverDelivery(database, SCOPE, ARTICLE, "delivery-uncertain",
    "2027-02-02T00:02:00.000Z", "not-the-receipt"), { result: "unverified", followup: false });
  assert.deepEqual(recoverDelivery(database, SCOPE, ARTICLE, "delivery-uncertain",
    "2027-03-31T12:00:00.000Z", `receipt-${ARTICLE}`), {
    result: "verified", receipt: `receipt-${ARTICLE}`, followup: false,
  });
  assert.throws(() => startFollowup(database, SCOPE, ARTICLE,
    "2027-02-03T12:00:00.000Z", "2027-03-01T12:00:00.000Z"), /mature observation/);
  assert.equal(startFollowup(database, SCOPE, ARTICLE,
    "2027-04-29T12:00:00.000Z", "2027-04-30T12:00:00.000Z").result, "started");
  const transitions = database.prepare("SELECT COUNT(*) AS count FROM transitions WHERE to_state='followup_started'").get().count;
  assert.equal(startFollowup(database, SCOPE, ARTICLE,
    "2027-04-29T12:00:00.000Z", "2027-05-01T12:00:00.000Z").result, "replay");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM transitions WHERE to_state='followup_started'").get().count,
    transitions);
  assert.throws(() => dispatchAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "delivery-uncertain",
    "2027-03-31T12:01:00.000Z", "accept-lost-response"), /not dispatchable/);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM destination_effects").get().count, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM followups").get().count, 1);
  close(database);
});

test("definitive failure, held, proposed and unverified work never receives followup", () => {
  const database = fixture();
  prepare(database, WEBSITE);
  approve(database, WEBSITE);
  claimAssignment(database, SCOPE, WEBSITE, `AP-${WEBSITE}`, "website-failed", "2027-02-02T00:00:00.000Z");
  assert.equal(dispatchAssignment(database, SCOPE, WEBSITE, `AP-${WEBSITE}`, "website-failed",
    "2027-02-02T00:01:00.000Z", "definitive-failure").effect, false);
  prepare(database, ARTICLE);
  approve(database, ARTICLE);
  claimAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "article-unverified", "2027-02-02T00:00:00.000Z");
  dispatchAssignment(database, SCOPE, ARTICLE, `AP-${ARTICLE}`, "article-unverified",
    "2027-02-02T00:01:00.000Z", "accept-lost-response");
  recoverDelivery(database, SCOPE, ARTICLE, "article-unverified", "2027-02-02T00:02:00.000Z", "bad");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM followups").get().count, 0);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM destination_effects").get().count, 1);
  close(database);
});

test("wrong owner, project, or sibling site cannot prepare", () => {
  const database = fixture();
  for (const scope of [
    { ...SCOPE, owner: "A2" },
    { ...SCOPE, project: "P2" },
    { ...SCOPE, site: "S2" },
  ]) {
    assert.throws(() => prepareAssignment(database, scope, ARTICLE, `bad-${scope.site}-${scope.owner}`, NOW), /scope/);
  }
  close(database);
});
