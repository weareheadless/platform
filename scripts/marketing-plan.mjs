#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";

const SCOPE = Object.freeze({ business: "B1", project: "P1", site: "S1", owner: "A1" });
const DEFAULT_NOW = "2027-05-01T00:00:00.000Z";
const PREPARATIONS = Object.freeze({
  article: Object.freeze({
    id: "A-O1-article-r2", action: "prepare_article", destination: "B1-blog",
    destinationRevision: "blog-r7", artifactRevision: "article-draft-r1",
  }),
  website: Object.freeze({
    id: "A-O1-website-r2", action: "prepare_website", destination: "S1-live-cms",
    destinationRevision: "cms-r12", artifactRevision: "website-draft-r1",
  }),
});
const DELIVERY_ACTIONS = Object.freeze({
  [PREPARATIONS.article.id]: "publish_article",
  [PREPARATIONS.website.id]: "publish_website_code",
});
const PLAN_OBJECTIVE = Object.freeze({
  metric: "qualifiedLeads", unit: "count", windowDays: 28,
  statement: "Increase qualified booking requests without exceeding verified business capacity.",
});
export const DEFAULT_PLAN = Object.freeze({
  revision: 2,
  opportunity: "O1",
  recommendationRevision: 2,
  proposalIndex: 0,
  objective: PLAN_OBJECTIVE.statement,
  metric: PLAN_OBJECTIVE.metric,
  unit: PLAN_OBJECTIVE.unit,
});
const DECISION = Object.freeze({
  id: "D2", owner: "A1", expectedContextRevision: 1, expectedPlanRevision: 1,
  nextPlanRevision: 2, opportunity: "O1", recommendationRevision: 2, proposalIndex: 0,
  reason: "Keep the booking objective and authorize two preparation drafts for review.",
  dissent: ["Social proposes an outreach post, but it is not selected for preparation."],
  commitments: ["Continue existing service commitments; do not add unapproved outreach."],
});

function assertScope(scope) {
  if (!scope || scope.business !== SCOPE.business || scope.project !== SCOPE.project
      || scope.site !== SCOPE.site || scope.owner !== SCOPE.owner
      || Object.keys(scope).length !== 4) throw new Error("Wrong owner or business/project/site scope");
}

function nowIso(now) {
  const value = now instanceof Date ? now.toISOString() : now;
  const match = typeof value === "string"
    && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) throw new Error("Invalid controlled time");
  const [, year, month, day, hour, minute, second, , , offsetHour, offsetMinute] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1
      || calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59
      || Number(second) > 59 || Number(offsetHour ?? 0) > 23 || Number(offsetMinute ?? 0) > 59) {
    throw new Error("Invalid controlled time");
  }
  return value;
}

function readCount(database, sql, ...args) {
  return database.prepare(sql).get(...args).count;
}

function transition(database, assignmentId, from, to, at, reason) {
  database.prepare(`INSERT INTO transitions (assignment_id,from_state,to_state,at,reason)
    VALUES (?,?,?,?,?)`).run(assignmentId, from, to, at, reason);
}

function targetFromAssignment(row) {
  return {
    assignment: row.id,
    opportunity: row.opportunity,
    recommendationRevision: row.recommendation_revision,
    destination: row.destination,
    destinationRevision: row.destination_revision,
    action: row.action,
    artifactRevision: row.artifact_revision,
  };
}

function deliveryTargetFromAssignment(row) {
  return { ...targetFromAssignment(row), action: DELIVERY_ACTIONS[row.id] };
}

function assignmentRow(database, assignmentId) {
  return database.prepare("SELECT * FROM assignments WHERE id=?").get(assignmentId);
}

function assertGrantCurrent(database, assignment, grant, at) {
  const plan = database.prepare("SELECT revision FROM current_plan WHERE business=?").get(assignment.business);
  const recommendation = database.prepare("SELECT revision,status FROM recommendations WHERE business=? AND id=?")
    .get(assignment.business, assignment.opportunity);
  const draft = database.prepare("SELECT artifact_revision FROM drafts WHERE assignment_id=?").get(assignment.id);
  if (!grant || grant.revoked !== 0 || Date.parse(grant.expires) <= Date.parse(at)
      || grant.plan_revision !== plan?.revision || grant.recommendation_revision !== recommendation?.revision
      || recommendation.status !== "active" || draft?.artifact_revision !== grant.artifact_revision
      || grant.assignment_id !== assignment.id || grant.business !== assignment.business
      || grant.project !== assignment.project || grant.site !== assignment.site
      || grant.action !== assignment.action || grant.destination !== assignment.destination
      || grant.destination_revision !== assignment.destination_revision
      || grant.artifact_revision !== assignment.artifact_revision) {
    throw new Error("Preparation or delivery authority is stale, revoked, or mismatched");
  }
}

function checkAssignmentScope(scope, assignment) {
  assertScope(scope);
  if (!assignment || assignment.business !== scope.business || assignment.project !== scope.project
      || assignment.site !== scope.site) throw new Error("Assignment destination is outside the exact site scope");
}

function acceptDecision(database, decision, at) {
  assertScope(SCOPE);
  const current = database.prepare("SELECT revision,context_revision FROM current_plan WHERE business=?")
    .get(SCOPE.business);
  if (!current || current.revision !== decision.expectedPlanRevision
      || current.context_revision !== decision.expectedContextRevision) {
    throw new Error("Plan decision lost its expected context/plan revision CAS");
  }
  const recommendation = database.prepare("SELECT revision,status FROM recommendations WHERE business=? AND id=?")
    .get(SCOPE.business, decision.opportunity);
  if (decision.owner !== SCOPE.owner || decision.nextPlanRevision !== current.revision + 1
      || decision.opportunity !== "O1" || decision.recommendationRevision !== 2
      || decision.proposalIndex === null || decision.proposalIndex === undefined
      || !recommendation || recommendation.status !== "active"
      || decision.recommendationRevision !== recommendation.revision + 1) {
    throw new Error("Plan decision is not an authorized owner recommendation");
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    const latest = database.prepare("SELECT revision,context_revision FROM current_plan WHERE business=?")
      .get(SCOPE.business);
    if (latest.revision !== decision.expectedPlanRevision
        || latest.context_revision !== decision.expectedContextRevision) {
      throw new Error("Plan decision lost its expected context/plan revision CAS");
    }
    database.prepare(`INSERT INTO decisions
      (id,business,owner,expected_context_revision,previous_revision,new_revision,opportunity,
       recommendation_revision,proposal_index,reason,dissent_json,commitments_json,at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      decision.id, SCOPE.business, decision.owner, decision.expectedContextRevision,
      current.revision, decision.nextPlanRevision, decision.opportunity,
      decision.recommendationRevision, decision.proposalIndex, decision.reason,
      JSON.stringify(decision.dissent), JSON.stringify(decision.commitments), at,
    );
    database.prepare("UPDATE current_plan SET revision=? WHERE business=?")
      .run(decision.nextPlanRevision, SCOPE.business);
    database.prepare("INSERT INTO plan_history (business,revision,reason,dissent_json,commitments_json,at) VALUES (?,?,?,?,?,?)")
      .run(SCOPE.business, decision.nextPlanRevision, decision.reason,
        JSON.stringify(decision.dissent), JSON.stringify(decision.commitments), at);
    database.prepare("UPDATE recommendations SET revision=?,proposal_index=? WHERE business=? AND id=?")
      .run(decision.recommendationRevision, decision.proposalIndex, SCOPE.business, decision.opportunity);
    database.exec("COMMIT");
    return { decisionId: decision.id, previousRevision: current.revision, revision: decision.nextPlanRevision };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function setupPlanSimulation(database, {
  now = DEFAULT_NOW,
  plan = DEFAULT_PLAN,
  grants = Object.values(PREPARATIONS),
} = {}) {
  const at = nowIso(now);
  if (!plan || plan.revision !== 2 || plan.opportunity !== "O1"
      || plan.recommendationRevision !== 2 || plan.proposalIndex !== 0
      || plan.metric !== "qualifiedLeads" || plan.unit !== "count"
      || plan.objective !== PLAN_OBJECTIVE.statement
      || !Array.isArray(grants) || grants.length !== 2
      || grants.some((grant) => !grant || ![PREPARATIONS.article.id, PREPARATIONS.website.id].includes(grant.id)
        || !grant.action || !grant.destination || !grant.destinationRevision || !grant.artifactRevision
        || grant.action !== PREPARATIONS[grant.id.includes("article") ? "article" : "website"].action
        || grant.destination !== PREPARATIONS[grant.id.includes("article") ? "article" : "website"].destination
        || grant.destinationRevision !== PREPARATIONS[grant.id.includes("article") ? "article" : "website"].destinationRevision
        || grant.artifactRevision !== PREPARATIONS[grant.id.includes("article") ? "article" : "website"].artifactRevision)
      || new Set(grants.map((grant) => grant.id)).size !== 2) {
    throw new Error("Setup requires the pinned plan and two distinct preparation grants");
  }
  database.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE businesses (id TEXT PRIMARY KEY, owner TEXT NOT NULL);
    CREATE TABLE sites (id TEXT PRIMARY KEY, business TEXT NOT NULL, project TEXT NOT NULL);
    CREATE TABLE current_plan (business TEXT PRIMARY KEY, revision INTEGER NOT NULL, context_revision INTEGER NOT NULL);
    CREATE TABLE decisions (
      id TEXT PRIMARY KEY, business TEXT NOT NULL, owner TEXT NOT NULL,
      expected_context_revision INTEGER NOT NULL, previous_revision INTEGER NOT NULL,
      new_revision INTEGER NOT NULL, opportunity TEXT NOT NULL, recommendation_revision INTEGER NOT NULL,
      proposal_index INTEGER NOT NULL, reason TEXT NOT NULL, dissent_json TEXT NOT NULL,
      commitments_json TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE plan_history (
      business TEXT NOT NULL, revision INTEGER NOT NULL, reason TEXT NOT NULL,
      dissent_json TEXT NOT NULL, commitments_json TEXT NOT NULL, at TEXT NOT NULL,
      PRIMARY KEY (business,revision)
    );
    CREATE TABLE recommendations (
      business TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, proposal_index INTEGER NOT NULL,
      depends_on TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', PRIMARY KEY (business,id)
    );
    CREATE TABLE objectives (
      business TEXT NOT NULL, plan_revision INTEGER NOT NULL, metric TEXT NOT NULL, unit TEXT NOT NULL,
      window_days INTEGER NOT NULL, statement TEXT NOT NULL, PRIMARY KEY (business,plan_revision)
    );
    CREATE TABLE assignments (
      id TEXT PRIMARY KEY, business TEXT NOT NULL, project TEXT NOT NULL, site TEXT NOT NULL,
      opportunity TEXT NOT NULL, recommendation_revision INTEGER NOT NULL, action TEXT NOT NULL,
      destination TEXT NOT NULL, destination_revision TEXT NOT NULL, artifact_revision TEXT NOT NULL,
      fact_dependency TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE preparation_grants (
      id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL UNIQUE, business TEXT NOT NULL,
      project TEXT NOT NULL, site TEXT NOT NULL, owner TEXT NOT NULL, plan_revision INTEGER NOT NULL,
      recommendation_revision INTEGER NOT NULL, action TEXT NOT NULL, destination TEXT NOT NULL,
      destination_revision TEXT NOT NULL, artifact_revision TEXT NOT NULL,
      expires TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE preparations (
      id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL UNIQUE, artifact_revision TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE preparation_attempts (
      assignment_id TEXT NOT NULL, attempt_id TEXT NOT NULL, at TEXT NOT NULL,
      PRIMARY KEY (assignment_id,attempt_id)
    );
    CREATE TABLE drafts (assignment_id TEXT PRIMARY KEY, artifact_revision TEXT NOT NULL);
    CREATE TABLE artifact_approvals (
      id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, owner TEXT NOT NULL, plan_revision INTEGER NOT NULL,
      recommendation_revision INTEGER NOT NULL, artifact_revision TEXT NOT NULL, action TEXT NOT NULL,
      destination TEXT NOT NULL, destination_revision TEXT NOT NULL, at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE delivery_approvals (
      id TEXT PRIMARY KEY, artifact_approval_id TEXT NOT NULL, assignment_id TEXT NOT NULL, owner TEXT NOT NULL,
      plan_revision INTEGER NOT NULL, recommendation_revision INTEGER NOT NULL, artifact_revision TEXT NOT NULL,
      action TEXT NOT NULL, destination TEXT NOT NULL, destination_revision TEXT NOT NULL,
      at TEXT NOT NULL, expires TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE delivery_attempts (
      id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, approval_id TEXT NOT NULL, status TEXT NOT NULL,
      at TEXT NOT NULL, reason TEXT, verified_at TEXT
    );
    CREATE TABLE destination_effects (
      assignment_id TEXT PRIMARY KEY, action TEXT NOT NULL, destination TEXT NOT NULL, destination_revision TEXT NOT NULL,
      artifact_revision TEXT NOT NULL, receipt TEXT NOT NULL, delivered_at TEXT NOT NULL
    );
    CREATE TABLE followups (
      assignment_id TEXT PRIMARY KEY, approval_id TEXT NOT NULL, started_at TEXT NOT NULL
    );
    CREATE TABLE transitions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id TEXT NOT NULL, from_state TEXT NOT NULL,
      to_state TEXT NOT NULL, at TEXT NOT NULL, reason TEXT NOT NULL
    );
    CREATE TABLE commitments (
      id TEXT PRIMARY KEY, business TEXT NOT NULL, opportunity TEXT NOT NULL, depends_on TEXT NOT NULL,
      status TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE fact_history (
      fact TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL, at TEXT NOT NULL,
      PRIMARY KEY (fact,revision)
    );
    CREATE TABLE evidence_baseline (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE evidence_approval (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE evidence_delivery (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE evidence_observation (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE jobs (id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
  database.prepare("INSERT INTO businesses VALUES (?,?)").run(SCOPE.business, SCOPE.owner);
  database.prepare("INSERT INTO sites VALUES (?,?,?)").run(SCOPE.site, SCOPE.business, SCOPE.project);
  database.prepare("INSERT INTO current_plan VALUES (?,?,?)").run(SCOPE.business, 1, 1);
  database.prepare("INSERT INTO recommendations VALUES (?,?,?,?,?,'active')")
    .run(SCOPE.business, "O1", 1, 1, JSON.stringify(["F1"]));
  database.prepare(`INSERT INTO plan_history VALUES (?,?,?,?,?,?)`).run(
    SCOPE.business, 1, "Previous owner rationale retained; validate capacity before publication.",
    JSON.stringify(["Earlier proposal asked for social outreach."]),
    JSON.stringify(["Existing qualified booking commitments remain in force."]), at,
  );
  database.prepare("INSERT INTO objectives VALUES (?,?,?,?,?,?)")
    .run(SCOPE.business, 1, PLAN_OBJECTIVE.metric, PLAN_OBJECTIVE.unit,
      PLAN_OBJECTIVE.windowDays, PLAN_OBJECTIVE.statement);
  database.prepare("INSERT INTO fact_history VALUES ('F1',1,'available',?)").run(at);
  database.prepare(`INSERT INTO commitments VALUES
    ('C-O2',?,'O2','[]','pending','Unrelated operational commitment continues.')`).run(SCOPE.business);

  const decision = acceptDecision(database, {
    ...DECISION, recommendationRevision: plan.recommendationRevision,
    proposalIndex: plan.proposalIndex,
  }, at);
  database.prepare("INSERT INTO objectives VALUES (?,?,?,?,?,?)")
    .run(SCOPE.business, decision.revision, PLAN_OBJECTIVE.metric, PLAN_OBJECTIVE.unit,
      PLAN_OBJECTIVE.windowDays, PLAN_OBJECTIVE.statement);
  for (const item of grants) {
    database.prepare(`INSERT INTO assignments
      (id,business,project,site,opportunity,recommendation_revision,action,destination,destination_revision,
       artifact_revision,fact_dependency,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'authorized',?)`).run(
      item.id, SCOPE.business, SCOPE.project, SCOPE.site, "O1", 2, item.action, item.destination,
      item.destinationRevision, item.artifactRevision, "F1", at,
    );
    database.prepare(`INSERT INTO preparation_grants
      (id,assignment_id,business,project,site,owner,plan_revision,recommendation_revision,action,destination,
       destination_revision,artifact_revision,expires)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      `PG-${item.id}`, item.id, SCOPE.business, SCOPE.project, SCOPE.site, SCOPE.owner,
      2, 2, item.action, item.destination, item.destinationRevision, item.artifactRevision,
      "2027-05-31T00:00:00.000Z",
    );
    database.prepare("INSERT INTO drafts VALUES (?,?)").run(item.id, item.artifactRevision);
    transition(database, item.id, "absent", "authorized", at, "Owner decision D2 granted preparation only.");
  }
  database.prepare(`INSERT INTO assignments
    (id,business,project,site,opportunity,recommendation_revision,action,destination,destination_revision,
     artifact_revision,fact_dependency,status,created_at)
    VALUES ('A-O1-social-r2',? ,? ,? ,'O1',2,'propose_social','B1-social','social-r1',
      'social-proposal-r1','F1','proposed',?)`).run(SCOPE.business, SCOPE.project, SCOPE.site, at);
  transition(database, "A-O1-social-r2", "absent", "proposed", at, "Proposal retained; owner did not authorize a social job.");
  const article = PREPARATIONS.article;
  database.prepare("INSERT INTO evidence_baseline VALUES (?,?)").run("BASE-O1-article-r2", JSON.stringify({
    target: {
      assignment: article.id, opportunity: "O1", recommendationRevision: 2,
      destination: article.destination, destinationRevision: article.destinationRevision,
      action: DELIVERY_ACTIONS[article.id], artifactRevision: article.artifactRevision,
    },
    metric: "qualifiedLeads",
    unit: "count",
    before: { start: "2027-01-01T00:00:00.000Z", end: "2027-01-29T00:00:00.000Z",
      source: "synthetic-qualified-booking-ledger", value: 12 },
    recordedAt: "2027-01-30T12:00:00.000Z",
    decisionCriteria: "Compare qualified booking requests over identical 28-day windows.",
    comparisonLimits: "Synthetic counts are descriptive; seasonality and channel mix are uncontrolled.",
  }));
  database.prepare(`INSERT INTO commitments (id,business,opportunity,depends_on,status,detail)
    VALUES ('O1-unrelated',?,'O1','[]','pending','Independent O1 commitment is not capacity-dependent.')`)
    .run(SCOPE.business);
  return Object.freeze({ scope: { ...SCOPE }, decision });
}

export function acceptPlanDecision(database, decision, now) {
  return acceptDecision(database, decision, nowIso(now));
}

export function prepareAssignment(database, scope, assignmentId, attemptId, now) {
  assertScope(scope);
  if (typeof assignmentId !== "string" || typeof attemptId !== "string" || !attemptId) {
    throw new Error("Assignment and attempt identity are required");
  }
  const at = nowIso(now);
  database.exec("BEGIN IMMEDIATE");
  try {
    const assignment = assignmentRow(database, assignmentId);
    checkAssignmentScope(scope, assignment);
    const prior = database.prepare("SELECT id,artifact_revision FROM preparations WHERE assignment_id=?")
      .get(assignmentId);
    database.prepare("INSERT OR IGNORE INTO preparation_attempts VALUES (?,?,?)").run(assignmentId, attemptId, at);
    if (prior) {
      database.exec("COMMIT");
      return { result: "replay", assignmentId, preparationId: prior.id, artifactRevision: prior.artifact_revision };
    }
    if (assignment.status !== "authorized") throw new Error("Assignment is not eligible for preparation");
    const grant = database.prepare("SELECT * FROM preparation_grants WHERE assignment_id=?").get(assignmentId);
    assertGrantCurrent(database, assignment, grant, at);
    if (grant.owner !== scope.owner || grant.plan_revision !== 2 || grant.recommendation_revision !== 2) {
      throw new Error("Preparation grant does not match the owner decision");
    }
    const preparationId = `PREP-${assignmentId}`;
    database.prepare("INSERT INTO preparations VALUES (?,?,?,?)")
      .run(preparationId, assignmentId, assignment.artifact_revision, at);
    database.prepare("INSERT INTO jobs VALUES (?,?,?,?)")
      .run(`JOB-${assignmentId}`, assignmentId, "prepare_draft", at);
    database.prepare("UPDATE assignments SET status='prepared' WHERE id=?").run(assignmentId);
    transition(database, assignmentId, "authorized", "prepared", at, `Preparation attempt ${attemptId}.`);
    database.exec("COMMIT");
    return { result: "prepared", assignmentId, preparationId, artifactRevision: assignment.artifact_revision };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function confirmationFor(assignment, approval) {
  const target = deliveryTargetFromAssignment(assignment);
  return approval && approval.assignment_id === assignment.id
    && approval.plan_revision === 2 && approval.recommendation_revision === target.recommendationRevision
    && approval.owner === SCOPE.owner && approval.artifact_revision === target.artifactRevision
    && approval.action === target.action && approval.destination === target.destination
    && approval.destination_revision === target.destinationRevision
    && approval.revoked === 0;
}

export function approveArtifact(database, scope, approval, now) {
  assertScope(scope);
  const at = nowIso(now);
  const assignment = assignmentRow(database, approval?.assignmentId);
  checkAssignmentScope(scope, assignment);
  const target = deliveryTargetFromAssignment(assignment);
  if (!approval || !["prepared", "approved"].includes(assignment.status)
      || approval.owner !== scope.owner || approval.planRevision !== 2
      || approval.recommendationRevision !== assignment.recommendation_revision
      || approval.artifactRevision !== target.artifactRevision
      || approval.action !== target.action || approval.destination !== target.destination
      || approval.destinationRevision !== target.destinationRevision) {
    throw new Error("Artifact approval does not match the exact prepared delivery target");
  }
  const current = database.prepare("SELECT revision FROM current_plan WHERE business=?").get(scope.business);
  const recommendation = database.prepare("SELECT revision,status FROM recommendations WHERE business=? AND id=?")
    .get(scope.business, assignment.opportunity);
  const draft = database.prepare("SELECT artifact_revision FROM drafts WHERE assignment_id=?").get(assignment.id);
  if (current.revision !== approval.planRevision
      || recommendation.revision !== approval.recommendationRevision || recommendation.status !== "active"
      || draft.artifact_revision !== approval.artifactRevision) {
    throw new Error("Artifact approval is for a superseded plan or changed draft");
  }
  const existing = database.prepare("SELECT * FROM artifact_approvals WHERE id=?").get(approval.approvalId);
  if (existing) {
    const same = existing.assignment_id === assignment.id && existing.owner === approval.owner
      && existing.plan_revision === approval.planRevision
      && existing.recommendation_revision === approval.recommendationRevision
      && existing.artifact_revision === approval.artifactRevision && existing.action === approval.action
      && existing.destination === approval.destination
      && existing.destination_revision === approval.destinationRevision && existing.revoked === 0;
    if (!same) throw new Error("Artifact approval identity conflicts with its original");
    return { result: "replay", approvalId: existing.id };
  }
  database.prepare(`INSERT INTO artifact_approvals
    (id,assignment_id,owner,plan_revision,recommendation_revision,artifact_revision,action,destination,
     destination_revision,at) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    approval.approvalId, assignment.id, approval.owner, approval.planRevision,
    approval.recommendationRevision, approval.artifactRevision, approval.action,
    approval.destination, approval.destinationRevision, at,
  );
  return { result: "recorded", approvalId: approval.approvalId };
}

export function confirmDelivery(database, scope, confirmation, now) {
  assertScope(scope);
  const at = nowIso(now);
  const assignment = assignmentRow(database, confirmation?.assignmentId);
  checkAssignmentScope(scope, assignment);
  const expires = confirmation?.expires === undefined ? NaN : Date.parse(nowIso(confirmation.expires));
  if (!confirmation || confirmation.owner !== scope.owner || confirmation.planRevision !== 2
      || confirmation.recommendationRevision !== assignment.recommendation_revision
      || !Number.isFinite(expires) || expires <= Date.parse(at)
      || !["prepared", "approved"].includes(assignment.status)) {
    throw new Error("Delivery confirmation is not owner-authorized for the current artifact");
  }
  const target = deliveryTargetFromAssignment(assignment);
  for (const key of ["artifactRevision", "action", "destination", "destinationRevision"]) {
    if (confirmation[key] !== target[key]) throw new Error("Delivery confirmation target changed");
  }
  const artifactApproval = database.prepare("SELECT * FROM artifact_approvals WHERE id=?")
    .get(confirmation.artifactApprovalId);
  if (!artifactApproval || artifactApproval.revoked !== 0
      || artifactApproval.assignment_id !== assignment.id
      || artifactApproval.artifact_revision !== confirmation.artifactRevision
      || artifactApproval.action !== confirmation.action
      || artifactApproval.destination !== confirmation.destination
      || artifactApproval.destination_revision !== confirmation.destinationRevision
      || artifactApproval.owner !== scope.owner
      || artifactApproval.plan_revision !== confirmation.planRevision
      || artifactApproval.recommendation_revision !== confirmation.recommendationRevision
      || Date.parse(at) < Date.parse(artifactApproval.at)) {
    throw new Error("Delivery permission requires approval of this exact artifact target");
  }
  const current = database.prepare("SELECT revision FROM current_plan WHERE business=?").get(scope.business);
  const rec = database.prepare("SELECT revision,status FROM recommendations WHERE business=? AND id=?")
    .get(scope.business, assignment.opportunity);
  const draft = database.prepare("SELECT artifact_revision FROM drafts WHERE assignment_id=?").get(assignment.id);
  if (current.revision !== confirmation.planRevision || rec.revision !== confirmation.recommendationRevision
      || assignment.recommendation_revision !== confirmation.recommendationRevision
      || rec.status !== "active" || draft.artifact_revision !== confirmation.artifactRevision) {
    throw new Error("Delivery confirmation was approved for a superseded plan or changed draft");
  }
  const existing = database.prepare("SELECT * FROM delivery_approvals WHERE id=?").get(confirmation.approvalId);
  if (existing) {
    if (!confirmationFor(assignment, existing) || existing.expires !== confirmation.expires) {
      throw new Error("Approval identity conflicts with its original");
    }
    return { result: "replay", approvalId: existing.id };
  }
  database.prepare(`INSERT INTO delivery_approvals
    (id,artifact_approval_id,assignment_id,owner,plan_revision,recommendation_revision,artifact_revision,action,
     destination,destination_revision,at,expires)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    confirmation.approvalId, confirmation.artifactApprovalId, assignment.id, confirmation.owner, confirmation.planRevision,
    confirmation.recommendationRevision, confirmation.artifactRevision, confirmation.action,
    confirmation.destination, confirmation.destinationRevision, at, confirmation.expires,
  );
  database.prepare("UPDATE assignments SET status='approved' WHERE id=?").run(assignment.id);
  transition(database, assignment.id, "prepared", "approved", at, "Owner confirmed exact artifact and destination.");
  return { result: "recorded", approvalId: confirmation.approvalId };
}

function requireCurrentApproval(database, scope, assignment, approvalId, at) {
  const approval = database.prepare("SELECT * FROM delivery_approvals WHERE id=?").get(approvalId);
  checkAssignmentScope(scope, assignment);
  if (!confirmationFor(assignment, approval) || Date.parse(approval.expires) <= Date.parse(at)) {
    throw new Error("Approval is missing, revoked, expired, or mismatched");
  }
  const recommendation = database.prepare("SELECT revision,status FROM recommendations WHERE business=? AND id=?")
    .get(assignment.business, assignment.opportunity);
  const plan = database.prepare("SELECT revision FROM current_plan WHERE business=?").get(assignment.business);
  const artifactApproval = database.prepare("SELECT revoked FROM artifact_approvals WHERE id=?")
    .get(approval.artifact_approval_id);
  if (assignment.recommendation_revision !== approval.recommendation_revision
      || recommendation?.revision !== approval.recommendation_revision || recommendation.status !== "active"
      || plan?.revision !== approval.plan_revision || artifactApproval?.revoked !== 0) {
    throw new Error("Delivery authority is stale or its artifact approval is revoked");
  }
  const grant = database.prepare("SELECT * FROM preparation_grants WHERE assignment_id=?").get(assignment.id);
  assertGrantCurrent(database, assignment, grant, at);
  return approval;
}

export function claimAssignment(database, scope, assignmentId, approvalId, attemptId, now) {
  assertScope(scope);
  const at = nowIso(now);
  database.exec("BEGIN IMMEDIATE");
  try {
    const assignment = assignmentRow(database, assignmentId);
    checkAssignmentScope(scope, assignment);
    if (assignment.status !== "approved") throw new Error("Assignment is not claimable");
    const approval = requireCurrentApproval(database, scope, assignment, approvalId, at);
    if (Date.parse(at) < Date.parse(approval.at)) throw new Error("Claim predates delivery permission");
    database.prepare(`INSERT INTO delivery_attempts (id,assignment_id,approval_id,status,at)
      VALUES (?,?,?,'claimed',?)`).run(attemptId, assignmentId, approvalId, at);
    database.prepare("UPDATE assignments SET status='claimed' WHERE id=?").run(assignmentId);
    transition(database, assignmentId, "approved", "claimed", at, `Claimed with approval ${approvalId}.`);
    database.exec("COMMIT");
    return { result: "claimed", attemptId };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function revokeApproval(database, approvalId) {
  const result = database.prepare("UPDATE delivery_approvals SET revoked=1 WHERE id=?").run(approvalId);
  if (result.changes !== 1) throw new Error("Unknown approval");
}

export function editDraft(database, assignmentId, artifactRevision) {
  const result = database.prepare("UPDATE drafts SET artifact_revision=? WHERE assignment_id=?")
    .run(artifactRevision, assignmentId);
  if (result.changes !== 1) throw new Error("Unknown draft");
}

export function changeCapacity(database, value, now) {
  const at = nowIso(now);
  const current = database.prepare("SELECT revision FROM fact_history WHERE fact='F1' ORDER BY revision DESC LIMIT 1").get();
  const revision = current.revision + 1;
  database.prepare("INSERT INTO fact_history VALUES ('F1',?,?,?)").run(revision, value, at);
  const rows = database.prepare(`SELECT id,status FROM assignments
    WHERE fact_dependency='F1' AND status IN ('authorized','prepared','approved','claimed')`).all();
  for (const row of rows) {
    database.prepare("UPDATE assignments SET status='held' WHERE id=?").run(row.id);
    database.prepare("UPDATE preparation_grants SET revoked=1 WHERE assignment_id=?").run(row.id);
    transition(database, row.id, row.status, "held", at, `Capacity fact changed to ${value}; fresh authorization required.`);
  }
  return { factRevision: revision, held: rows.map((row) => row.id) };
}

export function dispatchAssignment(database, scope, assignmentId, approvalId, attemptId, now, outcome) {
  assertScope(scope);
  const at = nowIso(now);
  database.exec("BEGIN IMMEDIATE");
  try {
    const assignment = assignmentRow(database, assignmentId);
    checkAssignmentScope(scope, assignment);
    if (assignment.status !== "claimed") throw new Error("Assignment is not dispatchable");
    requireCurrentApproval(database, scope, assignment, approvalId, at);
    const attempt = database.prepare("SELECT status,approval_id,at FROM delivery_attempts WHERE id=? AND assignment_id=?")
      .get(attemptId, assignmentId);
    if (!attempt || attempt.status !== "claimed" || attempt.approval_id !== approvalId) {
      throw new Error("Claim attempt is stale, terminal, or bound to another approval");
    }
    if (Date.parse(at) < Date.parse(attempt.at)) throw new Error("Dispatch predates claim");
    if (outcome === "definitive-failure") {
      database.prepare("UPDATE delivery_attempts SET status='failed',reason='synthetic definitive failure' WHERE id=?")
        .run(attemptId);
      database.prepare("UPDATE assignments SET status='failed' WHERE id=?").run(assignmentId);
      transition(database, assignmentId, "claimed", "failed", at, "Fake destination definitively refused; no effect recorded.");
      database.exec("COMMIT");
      return { result: "failed", effect: false };
    }
    if (outcome !== "accept-lost-response") throw new Error("Unknown synthetic destination outcome");
    const target = deliveryTargetFromAssignment(assignment);
    const receipt = `receipt-${assignmentId}`;
    database.prepare(`INSERT OR IGNORE INTO destination_effects
      (assignment_id,action,destination,destination_revision,artifact_revision,receipt,delivered_at)
      VALUES (?,?,?,?,?,?,?)`).run(assignmentId, target.action, target.destination, target.destinationRevision,
      target.artifactRevision, receipt, at);
    database.prepare("UPDATE delivery_attempts SET status='uncertain',reason='destination response lost' WHERE id=?")
      .run(attemptId);
    database.prepare("UPDATE assignments SET status='uncertain' WHERE id=?").run(assignmentId);
    transition(database, assignmentId, "claimed", "uncertain", at, "Destination accepted but response was lost.");
    database.exec("COMMIT");
    return { result: "uncertain", receipt: null };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function recoverDelivery(database, scope, assignmentId, attemptId, now, observedReceipt) {
  assertScope(scope);
  const at = nowIso(now);
  const assignment = assignmentRow(database, assignmentId);
  checkAssignmentScope(scope, assignment);
  if (assignment.status !== "uncertain") throw new Error("Only uncertain delivery can be recovered");
  const attempt = database.prepare("SELECT status,approval_id,at FROM delivery_attempts WHERE id=? AND assignment_id=?")
    .get(attemptId, assignmentId);
  if (!attempt || attempt.status !== "uncertain") throw new Error("Recovery attempt is not uncertain");
  const approval = database.prepare("SELECT * FROM delivery_approvals WHERE id=?").get(attempt.approval_id);
  const artifactApproval = approval
    && database.prepare("SELECT * FROM artifact_approvals WHERE id=?").get(approval.artifact_approval_id);
  const effect = database.prepare("SELECT * FROM destination_effects WHERE assignment_id=?").get(assignmentId);
  const target = deliveryTargetFromAssignment(assignment);
  if (!approval || approval.assignment_id !== assignmentId || approval.artifact_revision !== target.artifactRevision
      || approval.action !== target.action || approval.destination !== target.destination
      || approval.destination_revision !== target.destinationRevision || !artifactApproval
      || artifactApproval.assignment_id !== assignmentId || artifactApproval.artifact_revision !== target.artifactRevision) {
    throw new Error("Recovery evidence does not match the original immutable approvals");
  }
  const exact = effect && observedReceipt === effect.receipt
    && effect.action === target.action && effect.destination === target.destination
    && effect.destination_revision === target.destinationRevision
    && effect.artifact_revision === target.artifactRevision
    && Date.parse(at) >= Date.parse(effect.delivered_at)
    && Date.parse(effect.delivered_at) >= Date.parse(attempt.at);
  if (!exact) {
    database.prepare("UPDATE delivery_attempts SET reason='readback did not verify exact receipt' WHERE id=?")
      .run(attemptId);
    transition(database, assignmentId, "uncertain", "uncertain", at, "Readback did not verify exact destination receipt.");
    return { result: "unverified", followup: false };
  }
  database.prepare("UPDATE delivery_attempts SET status='verified',reason='exact receipt read back' WHERE id=?")
    .run(attemptId);
  database.prepare("UPDATE delivery_attempts SET verified_at=? WHERE id=?").run(at, attemptId);
  database.prepare("UPDATE assignments SET status='verified' WHERE id=?").run(assignmentId);
  transition(database, assignmentId, "uncertain", "verified", at, "Exact destination receipt verified by readback.");
  return { result: "verified", receipt: effect.receipt, followup: false };
}

export function startFollowup(database, scope, assignmentId, afterEnd, now) {
  assertScope(scope);
  const at = nowIso(now);
  const end = nowIso(afterEnd);
  const assignment = assignmentRow(database, assignmentId);
  checkAssignmentScope(scope, assignment);
  if (assignment.status !== "verified") throw new Error("Follow-up requires verified delivery");
  const attempt = database.prepare(`SELECT approval_id,verified_at FROM delivery_attempts
    WHERE assignment_id=? AND status='verified'`).get(assignmentId);
  if (!attempt) throw new Error("Follow-up requires a verified delivery receipt");
  const minVerifiedMaturity = Date.parse(attempt.verified_at) + 28 * 24 * 60 * 60 * 1000;
  if (Date.parse(at) < Math.max(Date.parse(end), minVerifiedMaturity)) {
    throw new Error("Follow-up requires a mature observation window and 28 days after verification");
  }
  const inserted = database.prepare("INSERT OR IGNORE INTO followups VALUES (?,?,?)")
    .run(assignmentId, attempt.approval_id, at);
  if (inserted.changes) {
    transition(database, assignmentId, "verified", "followup_started", at, "Mature post-delivery observation window started.");
    return { result: "started", at };
  }
  return { result: "replay", at: database.prepare("SELECT started_at AS at FROM followups WHERE assignment_id=?").get(assignmentId).at };
}

function evidenceScope() {
  return { business: SCOPE.business, project: SCOPE.project, site: SCOPE.site };
}

function evidenceRecords(database, now) {
  const assignment = assignmentRow(database, PREPARATIONS.article.id);
  const target = deliveryTargetFromAssignment(assignment);
  const approval = database.prepare("SELECT * FROM delivery_approvals WHERE assignment_id=?").get(assignment.id);
  const attempt = database.prepare("SELECT * FROM delivery_attempts WHERE assignment_id=? AND status='verified'").get(assignment.id);
  const effect = database.prepare("SELECT * FROM destination_effects WHERE assignment_id=?").get(assignment.id);
  if (!approval || !attempt || !effect) throw new Error("Verified article evidence is not complete");
  const baselineRow = database.prepare("SELECT payload FROM evidence_baseline WHERE id=?")
    .get("BASE-O1-article-r2");
  const baseline = JSON.parse(baselineRow.payload);
  const approvalRecord = {
    target, owner: approval.owner, id: approval.id, at: approval.at, expires: approval.expires,
  };
  const delivery = {
    target, approvalId: approval.id, attempt: attempt.id, receipt: effect.receipt,
    deliveredAt: effect.delivered_at, verifiedAt: attempt.verified_at,
    verification: "Exact synthetic receipt, artifact revision, destination and destination revision read back.",
  };
  const after = {
    start: "2027-03-03T12:00:00.000Z", end: "2027-03-31T12:00:00.000Z",
    source: "synthetic-qualified-booking-ledger", value: 15,
  };
  if (Date.parse(after.end) > Date.parse(now)) throw new Error("Synthetic observation window is not mature");
  const scope = evidenceScope();
  return {
    evidence: {
      baseline: { scope, data: baseline },
      approval: { scope, data: approvalRecord },
      delivery: { scope, data: delivery },
      observation: { scope, data: {
        after, attributionLimits: "Observed change is not causally attributed to this delivery.",
      } },
    },
    missingEvidence: {
      baseline: { scope, data: baseline },
      approval: { scope, data: approvalRecord },
      delivery: { scope, data: delivery },
      observation: { scope, data: {
        after: { ...after, value: null, missingReason: "Synthetic follow-up value unavailable." },
        attributionLimits: "Observed change is not causally attributed to this delivery.",
      } },
    },
  };
}

export function snapshotPlan(database) {
  const assignments = database.prepare(`SELECT id,opportunity,recommendation_revision AS recommendationRevision,
    action,destination,destination_revision AS destinationRevision,artifact_revision AS artifactRevision,status
    FROM assignments ORDER BY id`).all().map((row) => ({ ...row }));
  const transitions = database.prepare(`SELECT assignment_id AS assignmentId,from_state AS "from",
    to_state AS "to",at,reason FROM transitions ORDER BY seq`).all().map((row) => ({ ...row }));
  return { assignments, transitions };
}

export function runPlanProof() {
  const database = new DatabaseSync(":memory:");
  const now = DEFAULT_NOW;
  const setupAt = "2027-01-30T09:00:00.000Z";
  try {
    setupPlanSimulation(database, { now: setupAt, plan: DEFAULT_PLAN, grants: Object.values(PREPARATIONS) });
    const targetIds = [PREPARATIONS.article.id, PREPARATIONS.website.id];
    for (const id of targetIds) {
      prepareAssignment(database, SCOPE, id, `prepare-attempt-${id}-1`, "2027-01-30T10:00:00.000Z");
    }
    for (const id of targetIds) {
      prepareAssignment(database, SCOPE, id, `prepare-attempt-${id}-2`, "2027-01-30T10:01:00.000Z");
    }
    const article = assignmentRow(database, PREPARATIONS.article.id);
    const website = assignmentRow(database, PREPARATIONS.website.id);
    for (const row of [article, website]) {
      const confirmAt = "2027-01-31T10:00:00.000Z";
      const deliveryTarget = deliveryTargetFromAssignment(row);
      approveArtifact(database, SCOPE, {
        assignmentId: row.id, approvalId: `AA-${row.id}`, owner: SCOPE.owner,
        planRevision: 2, recommendationRevision: 2, artifactRevision: deliveryTarget.artifactRevision,
        action: deliveryTarget.action, destination: deliveryTarget.destination,
        destinationRevision: deliveryTarget.destinationRevision,
      }, confirmAt);
    }
    for (const row of [article, website]) {
      const deliveryTarget = deliveryTargetFromAssignment(row);
      confirmDelivery(database, SCOPE, {
        assignmentId: row.id, approvalId: `AP-${row.id}`, artifactApprovalId: `AA-${row.id}`,
        owner: SCOPE.owner, planRevision: 2, recommendationRevision: 2,
        artifactRevision: deliveryTarget.artifactRevision, action: deliveryTarget.action,
        destination: deliveryTarget.destination, destinationRevision: deliveryTarget.destinationRevision,
        expires: "2027-04-30T00:00:00.000Z",
      }, "2027-01-31T11:00:00.000Z");
    }
    claimAssignment(database, SCOPE, article.id, `AP-${article.id}`, "delivery-A1", "2027-02-01T12:00:00.000Z");
    claimAssignment(database, SCOPE, website.id, `AP-${website.id}`, "delivery-W1", "2027-02-01T12:00:00.000Z");
    dispatchAssignment(database, SCOPE, article.id, `AP-${article.id}`, "delivery-A1",
      "2027-02-01T12:01:00.000Z", "accept-lost-response");
    dispatchAssignment(database, SCOPE, website.id, `AP-${website.id}`, "delivery-W1",
      "2027-02-01T12:01:00.000Z", "definitive-failure");
    recoverDelivery(database, SCOPE, article.id, "delivery-A1", "2027-02-01T12:02:00.000Z", "wrong-receipt");
    revokeApproval(database, `AP-${article.id}`);
    recoverDelivery(database, SCOPE, article.id, "delivery-A1", "2027-02-02T12:00:00.000Z",
      `receipt-${article.id}`);
    startFollowup(database, SCOPE, article.id, "2027-03-31T12:00:00.000Z", "2027-03-31T12:01:00.000Z");

    const { assignments, transitions } = snapshotPlan(database);
    const decision = database.prepare("SELECT id,previous_revision AS previousRevision,new_revision AS revision,reason FROM decisions WHERE business=?")
      .get(SCOPE.business);
    const counts = {
      planRevision: database.prepare("SELECT revision FROM current_plan WHERE business=?").get(SCOPE.business).revision,
      decisions: readCount(database, "SELECT COUNT(*) AS count FROM decisions"),
      preparationGrants: readCount(database, "SELECT COUNT(*) AS count FROM preparation_grants WHERE revoked=0"),
      preparations: readCount(database, "SELECT COUNT(*) AS count FROM preparations"),
      preparationAttempts: readCount(database, "SELECT COUNT(*) AS count FROM preparation_attempts"),
      jobsCreated: readCount(database, "SELECT COUNT(*) AS count FROM jobs"),
      socialJobs: readCount(database, "SELECT COUNT(*) AS count FROM jobs WHERE assignment_id='A-O1-social-r2'"),
      destinationEffects: readCount(database, "SELECT COUNT(*) AS count FROM destination_effects"),
      verifiedDeliveries: readCount(database, "SELECT COUNT(*) AS count FROM delivery_attempts WHERE status='verified'"),
      followups: readCount(database, "SELECT COUNT(*) AS count FROM followups"),
      heldAssignments: readCount(database, "SELECT COUNT(*) AS count FROM assignments WHERE status='held'"),
    };
    const facts = evidenceRecords(database, now);
    return {
      contract: "marketing-plan/1",
      scope: { ...SCOPE },
      now,
      plan: {
        previousRevision: decision.previousRevision, revision: decision.revision, contextRevision: 1,
        opportunity: "O1", recommendationRevision: 2,
        decisionId: decision.id, proposalIndex: DECISION.proposalIndex, reason: decision.reason,
        dissent: DECISION.dissent, commitments: DECISION.commitments, objective: PLAN_OBJECTIVE.statement,
        metric: PLAN_OBJECTIVE.metric, unit: PLAN_OBJECTIVE.unit,
      },
      assignments: assignments.map((item) => ({
        id: item.id,
        channel: item.id.includes("-article-") ? "article"
          : item.id.includes("-website-") ? "website" : "social",
      })),
      transitions,
      actual: counts,
      evidence: facts.evidence,
      missingEvidence: facts.missingEvidence,
    };
  } finally {
    database.close();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    process.stdout.write(`${JSON.stringify(runPlanProof())}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
