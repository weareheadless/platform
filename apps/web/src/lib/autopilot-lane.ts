/**
 * The autopilot lane: decide CrawlSEO ideas on a customer's site, and implement the ones that
 * hold up. The timer calls it, and so does the button on the autopilot page.
 *
 * One turn per call, because a webmaster turn is 30-150 s and a request that ran five of them
 * would be killed halfway with no record of where it stopped. A timer calls it again.
 *
 * A decision that costs no turn — held, refused, failed — does not end the call: the lane takes
 * the next idea. A refusal is a result, not an error: nothing reaches the site, the reason is
 * kept, and the idea is left alone for a month so a model's mood cannot become a loop. A hold is
 * not a refusal: the question is asked of the owner and the idea comes back once they answer.
 */
import { recordStep, setStatus } from "@/lib/autopilot-log";
import { settleChange } from "@/lib/autopilot-settle";
import { listOpportunities, readBrief, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { db, first, nowIso } from "@/lib/db";
import type { D1Database } from "@/lib/d1";
import { requireSetting } from "@/lib/env";
import { IdeaCheckFailed, checkIdea, chooseIdea, verifyChange, type IdeaCheck } from "@/lib/idea-implement";
import { ownerRecord, readProfile } from "@/lib/profile";
import { readSiteForPage } from "@/lib/sites";
import { crawlseoSiteOf, readBindings } from "@/lib/views";
import { answerIfUnanswered, askOwner, webmasterTurn } from "@/lib/webmaster";

/** A refusal is a decision, not a retry target: an idea decided in this window is left alone. */
const RECENT_DAYS = 30;
/** How many customers one fleet call looks at before it gives up and asks the timer again. */
const FLEET_LOOK = 12;
/** How many ideas one call decides. A hold or a refusal is cheap; an implementation ends the call. */
const MAX_DECISIONS = 4;

export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

type Opportunity = { id: string; title: string; decisionReady: boolean };

export type Outcome = {
  state:
    | "idle"
    | "no-site"
    | "failed"
    | "refused"
    | "held"
    | "implemented"
    | "verified"
    | "corrected"
    | "unresolved"
    | "would-implement"
    | "would-refuse"
    | "would-hold"
    | "turn-failed"
    | "error";
  customerId: string;
  opportunityId?: string;
  title?: string;
  verdict?: string;
  reason?: string;
  question?: string | null;
  instruction?: string | null;
  model?: string | null;
  runId?: string;
  messageId?: string | null;
  site?: string;
  seconds?: number;
  error?: string;
  ready?: number;
  /** Everything this call decided, in the order it decided it. */
  decisions?: Outcome[];
};

/**
 * Every customer with a CrawlSEO project and a site we host.
 *
 * A connected site (somebody else's, reached through a connector) is deliberately not in the
 * scheduled fleet: the timer would edit a live site nobody asked it to touch that morning. Its
 * owner can still run the lane by hand from the Autopilot page, which is the switch to turn it
 * on per account when that is decided.
 */
export async function fleet(database: D1Database, limit: number): Promise<string[]> {
  const rows = await database
    .prepare(
      `SELECT c.id FROM customers c
       WHERE EXISTS (SELECT 1 FROM bindings b WHERE b.customer_id = c.id AND b.system = 'crawlseo_project')
         AND EXISTS (SELECT 1 FROM sites s WHERE s.customer_id = c.id AND s.status = 'ready' AND s.provider = 'emdash')
       ORDER BY c.id LIMIT ?1`,
    )
    .bind(limit)
    .all<{ id: string }>();
  return (rows.results ?? []).map((row) => row.id);
}

/**
 * The ideas this customer's autopilot should leave alone: decided in the window, or held and
 * still waiting for an answer. A held idea whose question the owner has since answered in the
 * site's chat is not handled — it is the one case where the same idea deserves another look.
 */
async function handledIdeas(database: D1Database, customerId: string): Promise<{ handled: Set<string>; asked: Map<string, string | null> }> {
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
  const runs = await database
    .prepare("SELECT opportunity_id, verdict, question, created_at FROM idea_runs WHERE customer_id = ?1 AND created_at >= ?2 ORDER BY created_at")
    .bind(customerId, since)
    .all<{ opportunity_id: string; verdict: string; question: string | null; created_at: string }>();
  const owner = await first<{ at: string | null }>(
    database
      .prepare(
        `SELECT max(created_at) AS at FROM chat_messages
         WHERE role = 'user' AND site_id IN (SELECT id FROM sites WHERE customer_id = ?1)`,
      )
      .bind(customerId),
  );
  const handled = new Set<string>();
  const asked = new Map<string, string | null>();
  for (const run of runs.results ?? []) {
    // A failed turn is a system fault, not a decision: the idea deserves another go.
    if (run.verdict === "failed") continue;
    if (run.verdict === "held") {
      asked.set(run.opportunity_id, run.question);
      // Written since the question was asked: the answer may be there now, so look again.
      if (owner?.at && owner.at > run.created_at) continue;
    }
    handled.add(run.opportunity_id);
  }
  return { handled, asked };
}

export async function runFor(customerId: string, opportunityId: string | undefined, dryRun: boolean): Promise<Outcome> {
  const database = await db();
  const bindings = await readBindings(database, customerId);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  if (!projectId) return { state: "idle", customerId, ready: 0 };

  let list;
  try {
    list = await listOpportunities(projectId, { status: "detected", limit: 40 });
  } catch (error) {
    return { state: "error", customerId, error: `CrawlSEO: ${error instanceof Error ? error.message : String(error)}` };
  }

  const ready = list.items.filter((item) => item.decisionReady).length;
  const { handled, asked } = await handledIdeas(database, customerId);
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  // The CrawlSEO context is per site: it is read for the site each idea lands on, once per site.
  const contexts = new Map<string, SiteContext | null>();
  const contextFor = async (siteId: string): Promise<SiteContext | null> => {
    if (!contexts.has(siteId)) {
      const mapped = crawlseoSiteOf(bindings, siteId);
      contexts.set(siteId, mapped ? await readSiteContext(mapped).catch(() => null) : null);
    }
    return contexts.get(siteId) ?? null;
  };
  // The owner's own record: where they work, what the site is for, and the facts they allow to
  // be stated. It is read here rather than from CrawlSEO because the app is where they wrote it.
  const owner = ownerRecord(await readProfile(database, customerId));

  const decisions: Outcome[] = [];
  const taken = new Set<string>();
  const steps = dryRun ? 1 : MAX_DECISIONS;

  const record = async (
    siteId: string,
    opportunity: Opportunity,
    title: string,
    verdict: "accepted" | "adapted" | "held" | "refused" | "failed",
    reason: string | null,
    instruction: string | null,
    question: string | null,
    model: string | null,
  ): Promise<string> => {
    const id = crypto.randomUUID();
    await database
      .prepare(
        `INSERT INTO idea_runs (id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction, question, message_id, model, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11)`,
      )
      .bind(id, customerId, siteId, opportunity.id, title, verdict, reason, instruction, question, model, nowIso())
      .run();
    return id;
  };

  for (let step = 0; step < steps; step += 1) {
    const chosen = opportunityId
      ? ((list.items.find((item) => item.id === opportunityId && !taken.has(item.id)) as Opportunity | undefined) ?? null)
      : chooseIdea(list.items as Opportunity[], new Set([...handled, ...taken]));
    if (!chosen) break;
    taken.add(chosen.id);

    const brief = await readBrief(projectId, chosen.id).catch(() => null);
    if (!brief) {
      decisions.push({ state: "error", customerId, opportunityId: chosen.id, error: "the brief could not be read" });
      continue;
    }

    const site = await readSiteForPage(database, customerId, brief.pageUrl);
    if (!site || site.status !== "ready") {
      decisions.push({ state: "no-site", customerId, opportunityId: chosen.id, title: brief.title });
      continue;
    }

    const context = await contextFor(site.id);
    let check: IdeaCheck;
    try {
      check = await checkIdea({ database, site, businessName: customer?.name ?? site.name ?? site.id, context, owner, brief });
    } catch (error) {
      const reason = error instanceof IdeaCheckFailed ? error.message : `the check could not be made: ${error instanceof Error ? error.message : String(error)}`;
      if (dryRun) return { state: "would-refuse", customerId, opportunityId: chosen.id, title: brief.title, reason, ready };
      const runId = await record(site.id, chosen, brief.title, "failed", reason, null, null, null);
      decisions.push({ state: "failed", customerId, opportunityId: chosen.id, title: brief.title, reason, runId });
      continue;
    }

    // A dry run decides and says so; it writes nothing, so it cannot make the autopilot skip
    // this idea for the next month.
    if (dryRun) {
      return {
        state: check.verdict === "hold" ? "would-hold" : check.verdict === "refuse" || !check.instruction ? "would-refuse" : "would-implement",
        customerId,
        opportunityId: chosen.id,
        title: brief.title,
        verdict: check.verdict,
        reason: check.reason,
        question: check.question,
        instruction: check.instruction,
        model: check.model,
        ready,
      };
    }

    if (check.verdict === "hold") {
      const question = check.question ?? check.reason;
      const runId = await record(site.id, chosen, brief.title, "held", check.reason, null, question, check.model);
      // Asked once. Re-holding the same question would only nag the owner about an answer they
      // have not given yet.
      if (asked.get(chosen.id) !== question) {
        await askOwner(
          database,
          site.id,
          `One thing I need before I can do "${brief.title}": ${question}\n\nAnswer here and I'll pick it up. Until then I've moved on to the next idea.`,
        );
      }
      decisions.push({ state: "held", customerId, opportunityId: chosen.id, title: brief.title, reason: check.reason, question, model: check.model, runId, site: site.url });
      continue;
    }

    const instruction = check.instruction;
    if (check.verdict === "refuse" || !instruction) {
      const reason = check.reason || "it did not make sense for the business";
      const runId = await record(site.id, chosen, brief.title, "refused", reason, null, null, check.model);
      decisions.push({ state: "refused", customerId, opportunityId: chosen.id, title: brief.title, reason, model: check.model, runId });
      continue;
    }

    const runId = await record(site.id, chosen, brief.title, check.verdict === "accept" ? "accepted" : "adapted", check.reason, instruction, null, check.model);
    const started = Date.now();
    const startedIso = new Date(started - 1000).toISOString();
    try {
      // Authored as the autopilot, not as a person: the conversation and every snapshot it takes
      // say where the instruction came from.
      await webmasterTurn(database, site, instruction, "autopilot");
    } catch (error) {
      console.error("[autopilot] turn failed", error);
      await answerIfUnanswered(database, site.id, "Sorry, something went wrong on my side and I couldn't finish. Nothing was changed on your live site. Try again in a moment.");
      const reason = error instanceof Error ? error.message : String(error);
      await database.prepare("UPDATE idea_runs SET verdict = 'failed', reason = ?1 WHERE id = ?2").bind(`the turn failed: ${reason}`, runId).run();
      return {
        state: "turn-failed",
        customerId,
        opportunityId: chosen.id,
        title: brief.title,
        verdict: check.verdict,
        reason,
        runId,
        decisions: [...decisions, { state: "turn-failed", customerId, opportunityId: chosen.id, title: brief.title, reason, error: reason }],
        error: reason,
      };
    }

    // "The model says it worked" is not evidence. A turn that changed something saved the site
    // just before its changes; a turn with no such save published nothing, whatever it replied.
    const reply = await first<{ id: string; body: string; snapshot_id: string | null }>(
      database
        .prepare("SELECT id, body, snapshot_id FROM chat_messages WHERE site_id = ?1 AND role = 'assistant' AND created_at >= ?2 ORDER BY rowid DESC LIMIT 1")
        .bind(site.id, startedIso),
    );
    if (!reply?.snapshot_id) {
      const said = (reply?.body ?? "it answered nothing").split("\n")[0]?.slice(0, 200) ?? "it answered nothing";
      await database.prepare("UPDATE idea_runs SET verdict = 'failed', reason = ?1 WHERE id = ?2").bind(`nothing went live: ${said}`, runId).run();
      return {
        state: "turn-failed",
        customerId,
        opportunityId: chosen.id,
        title: brief.title,
        verdict: check.verdict,
        reason: `nothing went live: ${said}`,
        runId,
        decisions: [...decisions, { state: "turn-failed", customerId, opportunityId: chosen.id, title: brief.title, reason: said }],
      };
    }

    const sent = await first<{ id: string }>(
      database
        .prepare("SELECT id FROM chat_messages WHERE site_id = ?1 AND role = 'user' AND body = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .bind(site.id, instruction),
    );
    if (sent?.id) await database.prepare("UPDATE idea_runs SET message_id = ?1 WHERE id = ?2").bind(sent.id, runId).run();
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "sent",
      verdict: "sent",
      detail: `Sent to the webmaster: ${instruction}`,
      instruction,
      messageId: sent?.id ?? null,
      model: check.model,
    });
    await setStatus(database, runId, "implemented", null, 0);

    // The second look, and the one correction it is allowed: shared with the button, so the two
    // paths behave the same.
    const settled = await settleChange({
      database,
      site,
      customerId,
      runId,
      title: brief.title,
      instruction,
      businessName: customer?.name ?? site.name ?? site.id,
      context,
      owner,
      pageUrl: brief.pageUrl,
    });

    const done: Outcome = {
      state: settled.state,
      customerId,
      opportunityId: chosen.id,
      title: brief.title,
      verdict: check.verdict,
      reason: settled.state === "verified" || settled.state === "corrected" ? settled.reason ?? check.reason : check.reason,
      instruction: settled.instruction,
      model: check.model,
      runId,
      messageId: sent?.id ?? null,
      site: site.url,
      seconds: Math.round((Date.now() - started) / 1000),
    };
    return { ...done, ready, decisions: [...decisions, done] };
  }

  if (!decisions.length) return { state: "idle", customerId, ready, decisions: [] };
  // Nothing was implemented, so report what was decided: a hold is the most useful thing to say,
  // because it is the one the owner can act on.
  const top = [...decisions].reverse().find((row) => row.state === "held") ?? decisions[decisions.length - 1];
  return { ...(top as Outcome), customerId, ready, decisions };
}

/** The strongest outcome of a call that implemented nothing: what a person would read first. */
export function summary(outcomes: Outcome[]): Outcome["state"] {
  if (outcomes.some((row) => row.state === "held")) return "held";
  if (outcomes.some((row) => row.state === "refused")) return "refused";
  if (outcomes.some((row) => row.state === "failed" || row.state === "error")) return "failed";
  if (outcomes.some((row) => row.state === "no-site")) return "no-site";
  return "idle";
}

/**
 * One lane at a time per customer.
 *
 * The timer, the button on the dashboard and a double click would otherwise edit the same site
 * at the same moment — two webmaster turns on one page. The lock is a row, not a variable,
 * because the two callers are different requests; a row older than the longest a lane can run
 * is taken over rather than trusted.
 */
const LOCK_STALE_MS = 20 * 60_000;

async function acquire(database: D1Database, customerId: string): Promise<boolean> {
  const now = Date.now();
  await database
    .prepare("DELETE FROM autopilot_locks WHERE customer_id = ?1 AND locked_at < ?2")
    .bind(customerId, new Date(now - LOCK_STALE_MS).toISOString())
    .run();
  const result = await database
    .prepare("INSERT INTO autopilot_locks (customer_id, locked_at) VALUES (?1, ?2) ON CONFLICT(customer_id) DO NOTHING")
    .bind(customerId, new Date(now).toISOString())
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export type Locked = Outcome | { state: "busy"; customerId: string };

/** The lane for this customer, or "busy" when another run is already working on it. */
export async function runLocked(customerId: string, opportunityId: string | undefined, dryRun: boolean): Promise<Locked> {
  if (dryRun) return runFor(customerId, opportunityId, true);
  const database = await db();
  if (!(await acquire(database, customerId))) return { state: "busy", customerId };
  try {
    return await runFor(customerId, opportunityId, false);
  } finally {
    await database.prepare("DELETE FROM autopilot_locks WHERE customer_id = ?1").bind(customerId).run().catch(() => undefined);
  }
}
