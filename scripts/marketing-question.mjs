#!/usr/bin/env node
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FIXTURE_SHA256 = "10b04e13910a85ea4ca39a966ce7a6d2715dc024347846a11c517e0d3ff52540";
const FIXTURE_PATH = new URL("../docs/fixtures/marketing-question-v1.json", import.meta.url);

function sameScope(left, right) {
  return left && right
    && left.business === right.business
    && left.project === right.project
    && left.site === right.site
    && left.owner === right.owner;
}

function sqlJson(value) {
  return JSON.stringify(value);
}

export function seedReplay(database, fixture, { seedQuestion = true } = {}) {
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE businesses (id TEXT PRIMARY KEY, owner TEXT NOT NULL);
    CREATE TABLE sites (id TEXT PRIMARY KEY, business TEXT NOT NULL REFERENCES businesses(id));
    CREATE TABLE plans (business TEXT PRIMARY KEY REFERENCES businesses(id), revision INTEGER NOT NULL);
    CREATE TABLE facts (
      business TEXT NOT NULL REFERENCES businesses(id), id TEXT NOT NULL, revision INTEGER NOT NULL,
      name TEXT NOT NULL, status TEXT NOT NULL, value TEXT, history TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (business, id)
    );
    CREATE TABLE opportunities (
      business TEXT NOT NULL REFERENCES businesses(id), id TEXT NOT NULL, revision INTEGER NOT NULL,
      depends_on TEXT NOT NULL, PRIMARY KEY (business, id)
    );
    CREATE TABLE questions (
      business TEXT NOT NULL REFERENCES businesses(id), project TEXT NOT NULL, site TEXT NOT NULL,
      id TEXT NOT NULL, revision INTEGER NOT NULL, fact TEXT NOT NULL, base_revision INTEGER NOT NULL,
      opportunity TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
      PRIMARY KEY (business, project, site, id, revision)
    );
    CREATE TABLE requests (
      business TEXT NOT NULL, project TEXT NOT NULL, site TEXT NOT NULL, question TEXT NOT NULL,
      question_revision INTEGER NOT NULL, fact TEXT NOT NULL, base_revision INTEGER NOT NULL,
      opportunity TEXT NOT NULL, opportunity_revision INTEGER NOT NULL, reason TEXT NOT NULL, role TEXT NOT NULL,
      UNIQUE (business, project, site, question, question_revision, role)
    );
    CREATE TABLE events (
      business TEXT NOT NULL, project TEXT NOT NULL, site TEXT NOT NULL,
      retry_id TEXT NOT NULL, payload TEXT NOT NULL, result TEXT NOT NULL,
      fact_revision INTEGER NOT NULL, PRIMARY KEY (business, project, site, retry_id)
    );
    CREATE TABLE stale_events (
      business TEXT NOT NULL, project TEXT NOT NULL, site TEXT NOT NULL,
      retry_id TEXT NOT NULL, payload TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY (business, project, site, retry_id)
    );
    CREATE TABLE reconsiderations (
      business TEXT NOT NULL, opportunity TEXT NOT NULL, fact TEXT NOT NULL, fact_revision INTEGER NOT NULL,
      reason TEXT NOT NULL, UNIQUE (business, opportunity, fact, fact_revision)
    );
    CREATE TABLE authorizations (business TEXT NOT NULL, opportunity TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE jobs (business TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE sends (business TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE publications (business TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0);
  `);

  const addBusiness = database.prepare("INSERT INTO businesses VALUES (?, ?)");
  const addSite = database.prepare("INSERT INTO sites VALUES (?, ?)");
  const addPlan = database.prepare("INSERT INTO plans VALUES (?, ?)");
  const addFact = database.prepare(
    "INSERT INTO facts (business,id,revision,name,status,value) VALUES (?,?,?,?,?,NULL)",
  );
  const addOpportunity = database.prepare("INSERT INTO opportunities VALUES (?,?,?,?)");
  for (const [business, project, site, owner] of [
    [fixture.scope.business, fixture.scope.project, fixture.scope.site, fixture.scope.owner],
    [fixture.control.business, fixture.control.project, fixture.control.site, fixture.control.owner],
  ]) {
    addBusiness.run(business, owner);
    addSite.run(site, business);
    addPlan.run(business, fixture.initial.planRevision);
  addFact.run(business, fixture.initial.fact.id, fixture.initial.fact.revision,
    fixture.initial.fact.name, fixture.initial.fact.status);
    addOpportunity.run(business, fixture.initial.opportunity.id, fixture.initial.opportunity.revision,
      sqlJson(fixture.initial.opportunity.dependsOn));
  }
  addOpportunity.run(fixture.scope.business, fixture.initial.unrelated.id, fixture.initial.unrelated.revision,
    sqlJson(fixture.initial.unrelated.dependsOn));
  addSite.run(fixture.siblingSite, fixture.scope.business);

  if (seedQuestion) {
    const scope = fixture.scope;
    const question = fixture.initial.question;
    database.prepare(`INSERT INTO questions
      (business,project,site,id,revision,fact,base_revision,opportunity,reason)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      scope.business, scope.project, scope.site, question.id, question.revision,
      question.fact, question.baseRevision, question.opportunity, question.reason,
    );
    const addRequest = database.prepare(`INSERT INTO requests
      (business,project,site,question,question_revision,fact,base_revision,opportunity,opportunity_revision,reason,role)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const request of fixture.initial.requests) {
      addRequest.run(scope.business, scope.project, scope.site, request.question, request.revision,
        question.fact, question.baseRevision, question.opportunity, fixture.initial.opportunity.revision,
        question.reason, request.role);
    }
  }
}

export function createReplay(fixture, database = new DatabaseSync(":memory:"), { seedQuestion = true } = {}) {
  seedReplay(database, fixture, { seedQuestion });

  function accept({ scope = fixture.scope, retryId, payload }) {
    if (!sameScope(scope, fixture.scope)) throw new Error("scope is absent, ambiguous or mismatched");
    if (typeof retryId !== "string" || !retryId) throw new Error("retry identity is required");
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("event payload is invalid");
    const owner = database.prepare("SELECT owner FROM businesses WHERE id=?").get(scope.business)?.owner;
    if (payload.actor !== owner) throw new Error("event actor is not the business owner");
    const payloadJson = sqlJson(payload);
    database.exec("BEGIN IMMEDIATE");
    try {
      const prior = database.prepare(`SELECT payload,result,fact_revision FROM events
        WHERE business=? AND project=? AND site=? AND retry_id=?`)
        .get(scope.business, scope.project, scope.site, retryId);
      if (prior) {
        const result = prior.payload === payloadJson
          ? { result: "replay", factRevision: prior.fact_revision }
          : { result: "conflict", factRevision: currentFactRevision(scope.business, fixture.initial.fact.id) };
        database.exec("COMMIT");
        return result;
      }
      const current = database.prepare("SELECT revision,value,history FROM facts WHERE business=? AND id=?")
        .get(scope.business, payload.fact);
      if (!current) throw new Error("event references an unknown fact");
      if (payload.kind === "answer") {
        const q = database.prepare(`SELECT fact,base_revision FROM questions
          WHERE business=? AND project=? AND site=? AND id=? AND revision=?`)
          .get(scope.business, scope.project, scope.site, payload.question, payload.questionRevision);
        if (!q || q.fact !== payload.fact) throw new Error("event references the wrong question");
        if (q.base_revision !== payload.baseRevision) throw new Error("question fact revision is stale");
      } else if (payload.kind !== "unsolicited") {
        throw new Error("event kind is unsupported");
      }

      if (payload.baseRevision !== current.revision) {
        database.prepare(`INSERT INTO stale_events VALUES (?,?,?,?,?,?)`)
          .run(scope.business, scope.project, scope.site, retryId, payloadJson, "fact revision is stale");
        database.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?)`)
          .run(scope.business, scope.project, scope.site, retryId, payloadJson, "retained_stale", current.revision);
        database.exec("COMMIT");
        return { result: "retained_stale", factRevision: current.revision };
      }

      const nextRevision = current.revision + 1;
      const history = JSON.parse(current.history);
      history.push({
        revision: nextRevision, value: payload.capacity, actor: payload.actor, at: payload.at,
        source: retryId, kind: payload.kind,
      });
      database.prepare(`UPDATE facts SET revision=?,status='known',value=?,history=?
        WHERE business=? AND id=?`).run(nextRevision, payload.capacity, sqlJson(history), scope.business, payload.fact);
      if (payload.kind === "answer") {
        database.prepare(`UPDATE questions SET status='answered'
          WHERE business=? AND project=? AND site=? AND id=? AND revision=?`)
          .run(scope.business, scope.project, scope.site, payload.question, payload.questionRevision);
      }
      const opportunities = database.prepare("SELECT id,depends_on FROM opportunities WHERE business=?")
        .all(scope.business);
      const addReconsideration = database.prepare(`INSERT OR IGNORE INTO reconsiderations
        (business,opportunity,fact,fact_revision,reason) VALUES (?,?,?,?,?)`);
      for (const opportunity of opportunities) {
        if (JSON.parse(opportunity.depends_on).includes(payload.fact)) {
          addReconsideration.run(scope.business, opportunity.id, payload.fact, nextRevision,
            `fact ${payload.fact} changed to revision ${nextRevision}`);
        }
      }
      database.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?)`)
        .run(scope.business, scope.project, scope.site, retryId, payloadJson, "accepted", nextRevision);
      database.exec("COMMIT");
      return { result: "accepted", factRevision: nextRevision };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  function currentFactRevision(business, factId) {
    return database.prepare("SELECT revision FROM facts WHERE business=? AND id=?").get(business, factId)?.revision ?? null;
  }

  function actual() {
    const scope = fixture.scope;
    const count = (sql, ...args) => database.prepare(sql).get(...args).count;
    const fact = database.prepare("SELECT value FROM facts WHERE business=? AND id=?")
      .get(scope.business, fixture.initial.fact.id);
    const unchangedSites = [fixture.siblingSite, fixture.control.site].filter((siteId) => {
      const site = database.prepare("SELECT business FROM sites WHERE id=?").get(siteId);
      if (!site) return false;
      const eventCount = count("SELECT COUNT(*) AS count FROM events WHERE site=?", siteId);
      if (eventCount !== 0) return false;
      if (site.business === fixture.control.business) {
        const controlFact = database.prepare("SELECT revision FROM facts WHERE business=? AND id=?")
          .get(site.business, fixture.initial.fact.id);
        return controlFact?.revision === fixture.initial.fact.revision
          && count("SELECT COUNT(*) AS count FROM events WHERE business=?", site.business) === 0;
      }
      return site.business === scope.business;
    });
    return {
      ownerQuestions: count("SELECT COUNT(*) AS count FROM questions WHERE business=?", scope.business),
      requestingRoles: count("SELECT COUNT(DISTINCT role) AS count FROM requests WHERE business=?", scope.business),
      sourceEvents: database.prepare("SELECT retry_id FROM events WHERE business=? AND result='accepted' ORDER BY rowid")
        .all(scope.business).map((row) => row.retry_id),
      retainedStaleEvents: database.prepare("SELECT retry_id FROM stale_events WHERE business=? ORDER BY rowid")
        .all(scope.business).map((row) => row.retry_id),
      currentCapacity: fact.value,
      reconsiderations: {
        O1: count("SELECT COUNT(*) AS count FROM reconsiderations WHERE business=? AND opportunity='O1'", scope.business),
        O2: count("SELECT COUNT(*) AS count FROM reconsiderations WHERE business=? AND opportunity='O2'", scope.business),
      },
      unchangedSites,
      planRevision: database.prepare("SELECT revision FROM plans WHERE business=?").get(scope.business).revision,
      authorizations: count("SELECT COALESCE(SUM(count),0) AS count FROM authorizations WHERE business=?", scope.business),
      jobsCreated: count("SELECT COALESCE(SUM(count),0) AS count FROM jobs WHERE business=?", scope.business),
      sends: count("SELECT COALESCE(SUM(count),0) AS count FROM sends WHERE business=?", scope.business),
      publications: count("SELECT COALESCE(SUM(count),0) AS count FROM publications WHERE business=?", scope.business),
    };
  }
  return { accept, actual, database };
}

export function replayFixture(fixture) {
  const replay = createReplay(fixture);
  const stepResults = [];
  for (const step of fixture.steps) {
    const original = fixture.events[step.event];
    if (!original) throw new Error(`step references missing event ${step.event}`);
    const payload = { ...original };
    if (Object.hasOwn(step, "replaceCapacity")) payload.capacity = step.replaceCapacity;
    const result = replay.accept({ retryId: step.event, payload });
    const actual = { ...result, O1: replay.actual().reconsiderations.O1 };
    stepResults.push({ event: step.event, ...(Object.hasOwn(step, "replaceCapacity") ? { replaceCapacity: step.replaceCapacity } : {}), actual });
  }
  const recordedEvents = Object.fromEntries(
    replay.database.prepare("SELECT retry_id,payload FROM events WHERE business=? ORDER BY rowid")
      .all(fixture.scope.business)
      .map((row) => [row.retry_id, JSON.parse(row.payload)]),
  );
  return {
    fixture: fixture.fixture,
    scope: fixture.scope,
    initial: fixture.initial,
    events: recordedEvents,
    steps: stepResults,
    actual: replay.actual(),
  };
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks);
  const digest = createHash("sha256").update(raw).digest("hex");
  const pinned = await readFile(FIXTURE_PATH);
  if (digest !== FIXTURE_SHA256 || !raw.equals(pinned)) throw new Error("input does not match the pinned marketing-question fixture");
  const fixture = JSON.parse(raw.toString("utf8"));
  process.stdout.write(`${JSON.stringify(replayFixture(fixture))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
