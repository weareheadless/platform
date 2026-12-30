import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createReplay } from "./marketing-question.mjs";

const FIXTURE_SHA256 = "10b04e13910a85ea4ca39a966ce7a6d2715dc024347846a11c517e0d3ff52540";
const FIXTURE_BYTES = readFileSync(new URL("../docs/fixtures/marketing-question-v1.json", import.meta.url));

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const FIXTURE = deepFreeze(JSON.parse(FIXTURE_BYTES.toString("utf8")));
const SCOPE_KEYS = ["business", "owner", "project", "site"];

function exactScope(scope) {
  return scope && typeof scope === "object" && !Array.isArray(scope)
    && isDeepStrictEqual(Object.keys(scope).sort(), SCOPE_KEYS)
    && isDeepStrictEqual(scope, FIXTURE.scope);
}

function requireScope(scope) {
  if (!exactScope(scope)) throw new Error("Wrong owner or scope");
}

function requestShape(request) {
  return request && typeof request === "object" && !Array.isArray(request)
    && isDeepStrictEqual(Object.keys(request).sort(), [
      "baseRevision", "fact", "opportunity", "opportunityRevision", "question", "reason", "revision",
    ]);
}

function storedReview(row) {
  return {
    opportunity: row.opportunity,
    revision: row.revision,
    fact: row.fact,
    factRevision: row.fact_revision ?? row.factRevision,
    event: row.event,
    state: row.state,
  };
}

/** Opens only the byte-exact synthetic v1 fixture. All state lives in a fresh local SQLite DB. */
export function openWah(rawBytes) {
  if (!Buffer.isBuffer(rawBytes)
      || createHash("sha256").update(rawBytes).digest("hex") !== FIXTURE_SHA256
      || !rawBytes.equals(FIXTURE_BYTES)) {
    throw new Error("input does not match the pinned marketing-question fixture");
  }

  const database = new DatabaseSync(":memory:");
  const replay = createReplay(FIXTURE, database, { seedQuestion: false });
  database.exec(`
    CREATE TABLE team_reviews (
      business TEXT NOT NULL, project TEXT NOT NULL, site TEXT NOT NULL,
      opportunity TEXT NOT NULL, revision INTEGER NOT NULL,
      fact TEXT NOT NULL, fact_revision INTEGER NOT NULL, event TEXT NOT NULL,
      state TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (business, project, site, opportunity, revision, fact, fact_revision, event)
    );
  `);
  let closed = false;
  function assertOpen() {
    if (closed) throw new Error("adapter is closed");
  }

  function request(scope, role, request) {
    assertOpen();
    requireScope(scope);
    const expectedQuestion = FIXTURE.initial.question;
    const expectedOpportunity = FIXTURE.initial.opportunity;
    const expected = {
      question: expectedQuestion.id,
      revision: expectedQuestion.revision,
      fact: expectedQuestion.fact,
      baseRevision: expectedQuestion.baseRevision,
      opportunity: expectedQuestion.opportunity,
      opportunityRevision: expectedOpportunity.revision,
      reason: expectedQuestion.reason,
    };
    if (!requestShape(request) || !isDeepStrictEqual(request, expected)) {
      throw new Error("Request does not match the pinned question and dependency");
    }
    if (!FIXTURE.initial.requests.some((entry) => entry.role === role)) {
      throw new Error("Role is not a pinned requester");
    }

    database.exec("BEGIN IMMEDIATE");
    try {
      const current = database.prepare("SELECT revision FROM facts WHERE business=? AND id=?")
        .get(scope.business, expected.fact);
      if (!current) throw new Error("Question fact is not in scope");
      if (current.revision > expected.baseRevision) {
        database.exec("COMMIT");
        return "known";
      }
      database.prepare(`INSERT OR IGNORE INTO questions
        (business,project,site,id,revision,fact,base_revision,opportunity,reason)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        scope.business, scope.project, scope.site, expected.question, expected.revision,
        expected.fact, expected.baseRevision, expected.opportunity, expected.reason,
      );
      const question = database.prepare(`SELECT fact,base_revision,opportunity,reason FROM questions
        WHERE business=? AND project=? AND site=? AND id=? AND revision=?`)
        .get(scope.business, scope.project, scope.site, expected.question, expected.revision);
      if (!question || question.fact !== expected.fact || question.base_revision !== expected.baseRevision
          || question.opportunity !== expected.opportunity || question.reason !== expected.reason) {
        throw new Error("Question reference conflicts with its original");
      }
      database.prepare(`INSERT OR IGNORE INTO requests
        (business,project,site,question,question_revision,fact,base_revision,opportunity,opportunity_revision,reason,role)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(scope.business, scope.project, scope.site, expected.question, expected.revision, expected.fact,
          expected.baseRevision, expected.opportunity, expected.opportunityRevision, expected.reason, role);
      database.exec("COMMIT");
      return "open";
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  function answer(scope, event, payload) {
    assertOpen();
    requireScope(scope);
    if (typeof event !== "string" || !Object.hasOwn(FIXTURE.events, event)) {
      throw new Error("Event is not in the pinned fixture");
    }
    const pinned = FIXTURE.events[event];
    const changedE1 = event === "E1" && payload && typeof payload === "object"
      && !Array.isArray(payload) && typeof payload.capacity === "string"
      && payload.capacity !== pinned.capacity
      && isDeepStrictEqual({ ...payload, capacity: pinned.capacity }, pinned);
    if (!isDeepStrictEqual(payload, pinned) && !changedE1) {
      throw new Error("Payload does not match the pinned event");
    }
    const prior = database.prepare(`SELECT payload FROM events
      WHERE business=? AND project=? AND site=? AND retry_id=?`)
      .get(scope.business, scope.project, scope.site, event);
    if (changedE1 && !prior) throw new Error("Changed E1 requires its original event first");
    if (event === "E2" && !database.prepare(`SELECT 1 AS found FROM events
      WHERE business=? AND project=? AND site=? AND retry_id='E1' AND result='accepted'`)
      .get(scope.business, scope.project, scope.site)) {
      throw new Error("E2 requires accepted E1");
    }
    if (event === "E3" && !database.prepare(`SELECT 1 AS found FROM events
      WHERE business=? AND project=? AND site=? AND retry_id='E2' AND result='accepted'`)
      .get(scope.business, scope.project, scope.site)) {
      throw new Error("E3 requires accepted E2");
    }
    const result = replay.accept({
      scope,
      retryId: event,
      payload: changedE1 ? { ...pinned, capacity: payload.capacity } : pinned,
    });
    return { result: result.result, factRevision: result.factRevision, O1: replay.actual().reconsiderations.O1 };
  }

  function recordReview(scope, review) {
    assertOpen();
    requireScope(scope);
    const keys = ["event", "fact", "factRevision", "opportunity", "revision", "state"];
    if (!review || typeof review !== "object" || Array.isArray(review)
        || !isDeepStrictEqual(Object.keys(review).sort(), keys)) {
      throw new Error("Review shape is invalid");
    }
    const opportunity = database.prepare("SELECT depends_on,revision FROM opportunities WHERE business=? AND id=?")
      .get(scope.business, review.opportunity);
    if (!opportunity || opportunity.revision !== review.revision
        || !JSON.parse(opportunity.depends_on).includes(review.fact)
        || review.state !== "pending") {
      throw new Error("Review does not match an active recommendation dependency");
    }
    const event = database.prepare(`SELECT result,fact_revision,payload FROM events
      WHERE business=? AND project=? AND site=? AND retry_id=?`)
      .get(scope.business, scope.project, scope.site, review.event);
    if (!event || event.result !== "accepted" || event.fact_revision !== review.factRevision
        || JSON.parse(event.payload).fact !== review.fact) {
      throw new Error("Review does not reference an accepted fact revision");
    }
    const reconsideration = database.prepare(`SELECT 1 AS found FROM reconsiderations
      WHERE business=? AND opportunity=? AND fact=? AND fact_revision=?`)
      .get(scope.business, review.opportunity, review.fact, review.factRevision);
    if (!reconsideration) throw new Error("Review has no matching reconsideration");

    const normalized = storedReview(review);
    const payload = JSON.stringify(normalized);
    const old = database.prepare(`SELECT payload FROM team_reviews
      WHERE business=? AND project=? AND site=? AND opportunity=? AND revision=?
        AND fact=? AND fact_revision=? AND event=?`)
      .get(scope.business, scope.project, scope.site, review.opportunity, review.revision,
        review.fact, review.factRevision, review.event);
    if (old) {
      if (old.payload !== payload) throw new Error("Review identity conflicts with its original");
      return "replay";
    }
    database.exec("BEGIN IMMEDIATE");
    try {
      database.prepare(`INSERT INTO team_reviews
        (business,project,site,opportunity,revision,fact,fact_revision,event,state,payload)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
        scope.business, scope.project, scope.site, review.opportunity, review.revision,
        review.fact, review.factRevision, review.event, review.state, payload,
      );
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return "recorded";
  }

  function snapshot() {
    assertOpen();
    const scope = { ...FIXTURE.scope };
    const questions = database.prepare(`SELECT id AS question,revision,fact,base_revision AS baseRevision,
      opportunity,reason,status FROM questions
      WHERE business=? AND project=? AND site=? ORDER BY rowid`)
      .all(scope.business, scope.project, scope.site).map((row) => ({ ...row }));
    const requests = database.prepare(`SELECT role,question,question_revision AS revision,fact,
      base_revision AS baseRevision,opportunity,opportunity_revision AS opportunityRevision,reason
      FROM requests WHERE business=? AND project=? AND site=? ORDER BY rowid`)
      .all(scope.business, scope.project, scope.site).map((row) => ({ ...row }));
    const events = Object.fromEntries(database.prepare(`SELECT retry_id,payload FROM events
      WHERE business=? AND project=? AND site=? ORDER BY rowid`)
      .all(scope.business, scope.project, scope.site)
      .map((row) => [row.retry_id, JSON.parse(row.payload)]));
    const reviews = database.prepare(`SELECT opportunity,revision,fact,fact_revision,event,state
      FROM team_reviews WHERE business=? AND project=? AND site=? ORDER BY rowid`)
      .all(scope.business, scope.project, scope.site).map(storedReview);
    return { scope, actual: replay.actual(), questions, requests, events, reviews };
  }

  function close() {
    if (!closed) {
      database.close();
      closed = true;
    }
  }

  return Object.freeze({ request, answer, recordReview, snapshot, close });
}
