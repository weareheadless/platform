// From a trusted CrawlSEO checkout: node --import tsx <platform>/scripts/verify-marketing-plan.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runPlanProof } from "./marketing-plan.mjs";

const module = await import(pathToFileURL(resolve("lib/research/marketing-cycle.ts")));
const { observe } = module.default ?? module;
const proof = JSON.parse(JSON.stringify(runPlanProof()));
const { scope, plan, assignments, evidence, missingEvidence } = proof;
const fixture = JSON.parse(readFileSync(new URL("../docs/fixtures/marketing-question-v1.json", import.meta.url)));
assert.equal(proof.contract, "marketing-plan/1");
assert.deepEqual(scope, fixture.scope);
assert.deepEqual([plan.revision, plan.opportunity, plan.recommendationRevision, plan.metric, plan.unit],
  [2, "O1", 2, "qualifiedLeads", "count"]);
assert.ok(plan.objective.trim());
assert.equal(plan.proposalIndex, 0);
assert.deepEqual(proof.actual, {
  planRevision: 2, decisions: 1, preparationGrants: 2, preparations: 2,
  preparationAttempts: 4, jobsCreated: 2, socialJobs: 0, destinationEffects: 1,
  verifiedDeliveries: 1, followups: 1, heldAssignments: 0,
});
assert.deepEqual(assignments.map(a => a.channel).sort(), ["article", "social", "website"]);
assert.equal(new Set(assignments.map(a => a.id)).size, 3);
const { target, before, metric, unit } = evidence.baseline.data;
assert.equal(target.assignment, assignments.find(a => a.channel === "article").id);
assert.equal(target.action, "publish_article");
let previous = -Infinity;
for (const transition of proof.transitions) {
  assert.ok(Date.parse(transition.at) >= previous, `Out of order: ${transition.to}`);
  previous = Date.parse(transition.at);
}
for (const { id, channel } of assignments) {
  const steps = proof.transitions.filter(t => t.assignmentId === id);
  const states = steps.map(t => t.to);
  if (channel === "social") {
    assert.deepEqual(states, ["proposed"]);
    continue;
  }
  for (const state of ["prepared", "approved", "claimed"]) {
    assert.equal(states.filter(s => s === state).length, 1);
  }
  if (channel === "website") {
    assert.equal(states.at(-1), "failed");
    assert.ok(!states.includes("followup_started"));
    continue;
  }
  assert.deepEqual(states.slice(-4), ["uncertain", "uncertain", "verified", "followup_started"]);
  assert.equal(steps.find(t => t.to === "approved").at, evidence.approval.data.at);
  assert.equal(steps.at(-4).at, evidence.delivery.data.deliveredAt);
  assert.equal(steps.at(-2).at, evidence.delivery.data.verifiedAt);
}
assert.deepEqual([target.opportunity, target.recommendationRevision, metric, unit],
  [plan.opportunity, plan.recommendationRevision, plan.metric, plan.unit]);
const { after } = evidence.observation.data;
for (const p of [before, after]) {
  assert.equal(Date.parse(p.end) - Date.parse(p.start), 28 * 86400000);
  assert.ok(Number.isFinite(p.value));
}
const alternative = structuredClone(evidence);
const { missingReason } = missingEvidence.observation.data.after;
assert.ok(missingReason.trim());
Object.assign(alternative.observation.data.after, { value: null, missingReason });
assert.deepEqual(missingEvidence, alternative);

// Only the decision fields used by observe(). Director execution is a separate test.
const decision = { id: "O1", previousRevision: 1, proposalIndex: 0 };
const history = () => ({
  team: { scope }, cycles: [{ cutoff: "2027-01-29T12:00:00Z", decision: { decisions: [{ ...decision }] } }], outcomes: [],
});
const now = new Date(proof.now);
for (const [record, difference] of [[evidence, after.value - before.value], [missingEvidence, null]]) {
  const h = history();
  observe(h, record, now);
  observe(h, structuredClone(record), now);
  assert.equal(h.outcomes.length, 1);
  assert.equal(h.outcomes[0].difference, difference);
  assert.equal(h.outcomes[0].causalAttribution, "unestablished");
  const saved = structuredClone(h);
  assert.throws(() => observe(h, record === evidence ? missingEvidence : evidence, now), /conflict/i);
  assert.deepEqual(h, saved);
}

for (const field of Object.keys(evidence)) {
  const foreign = structuredClone(evidence);
  foreign[field].scope.site = fixture.siblingSite;
  assert.throws(() => observe(history(), foreign, now), /scope/i);
}
for (const [key, value] of Object.entries(fixture.control)) {
  const h = history();
  h.team.scope = { ...scope, [key]: value };
  assert.throws(() => observe(h, evidence, now), /scope|mismatch/i);
  assert.equal(h.outcomes.length, 0);
}
for (const key of Object.keys(target)) {
  const changed = structuredClone(evidence);
  changed.delivery.data.target[key] = typeof target[key] === "number" ? 3 : `${target[key]}-changed`;
  assert.throws(() => observe(history(), changed, now), /mismatch/i);
}
for (const change of [{ previousRevision: 0 }, { proposalIndex: null }]) {
  const h = history();
  Object.assign(h.cycles[0].decision.decisions[0], change);
  assert.throws(() => observe(h, evidence, now), /strategy revision/i);
}
assert.throws(() => observe(history(), evidence, new Date(Date.parse(after.end) - 1)), /immature/i);
observe(history(), evidence, new Date(after.end));
console.log(JSON.stringify({ actual: proof.actual, difference: after.value - before.value,
  missingDifference: null, causalAttribution: "unestablished" }));
