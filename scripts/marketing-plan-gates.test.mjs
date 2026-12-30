import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as sim from "./marketing-plan.mjs";

// Change one input at a time in a fresh disposable database. Every case starts
// with a valid grant so an unrelated failure cannot mask a missing recheck.
const changes = {
  plan: "UPDATE current_plan SET revision=3",
  recommendation: "UPDATE recommendations SET revision=3",
  assignment: "UPDATE assignments SET recommendation_revision=3",
  destination: "UPDATE assignments SET destination='other'",
  destinationRevision: "UPDATE assignments SET destination_revision='next'",
  artifact: "UPDATE drafts SET artifact_revision='edited'",
  artifactPermission: "UPDATE artifact_approvals SET revoked=1",
  deliveryPermission: "UPDATE delivery_approvals SET revoked=1",
  action: "UPDATE delivery_approvals SET action='prepare_article'",
  scope: "UPDATE assignments SET site='S2'",
};
for (const stage of ["claim", "dispatch"]) {
  test(`${stage} rechecks each target and authorization field independently`, () => {
    for (const [name, sql] of Object.entries({ ...changes, valid: null })) {
      const db = new DatabaseSync(":memory:");
      try {
        const { scope } = sim.setupPlanSimulation(db, { now: "2027-01-30T09:00:00Z" });
        const id = "A-O1-article-r2";
        sim.prepareAssignment(db, scope, id, "prep", "2027-01-30T10:00:00Z");
        const exact = {
          assignmentId: id, owner: scope.owner, planRevision: 2, recommendationRevision: 2,
          artifactRevision: "article-draft-r1", action: "publish_article",
          destination: "B1-blog", destinationRevision: "blog-r7",
        };
        const permission = {
          ...exact, approvalId: "publish", artifactApprovalId: "draft", expires: "2027-03-01T00:00:00Z",
        };
        const confirm = () => sim.confirmDelivery(db, scope, permission, "2027-01-31T11:00:00Z");
        const args = [db, scope, id, "publish", "attempt"];
        const claim = () => sim.claimAssignment(...args, "2027-02-01T12:00:00Z");
        const dispatch = () => sim.dispatchAssignment(...args, "2027-02-01T12:01:00Z", "accept-lost-response");
        assert.throws(confirm);
        sim.approveArtifact(db, scope, { ...exact, approvalId: "draft" }, "2027-01-31T10:00:00Z");
        assert.throws(claim);
        confirm();
        if (stage === "dispatch") claim();
        if (sql) db.exec(sql);
        const operation = stage === "claim" ? claim : dispatch;
        const prior = sim.snapshotPlan(db);
        if (sql) {
          assert.throws(operation, name);
          assert.deepEqual(sim.snapshotPlan(db), prior, name);
        } else {
          assert.equal(operation().result, stage === "claim" ? "claimed" : "uncertain");
        }
        assert.equal(db.prepare("SELECT count(*) AS n FROM destination_effects").get().n,
          Number(!sql && stage === "dispatch"), name);
      } finally {
        db.close();
      }
    }
  });
}
