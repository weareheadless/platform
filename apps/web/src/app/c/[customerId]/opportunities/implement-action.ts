"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { recordStep, setStatus } from "@/lib/autopilot-log";
import { settleChange } from "@/lib/autopilot-settle";
import { readBrief, readSiteContext } from "@/lib/crawlseo";
import { db, first, nowIso } from "@/lib/db";
import { IdeaCheckFailed, checkIdea, type IdeaCheck } from "@/lib/idea-implement";
import { ownerRecord, readProfile } from "@/lib/profile";
import { readSiteForPage, reviewedDestination } from "@/lib/sites";
import { answerIfUnanswered, askOwner, webmasterTurn } from "@/lib/webmaster";
import { crawlseoSiteRef, readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { withMarketingReturn } from "../marketing-return-context";

const ideaPath = (customerId: string, opportunityId: string) => `/c/${customerId}/opportunities/${opportunityId}`;

type RunVerdict = "accepted" | "adapted" | "held" | "refused" | "failed";

/** Whether the turn left a change waiting for the owner: a draft to publish, or a held change. */
function hasPendingCard(cardsJson: string | null | undefined): boolean {
  if (!cardsJson) return false;
  try {
    const cards = JSON.parse(cardsJson) as unknown;
    return Array.isArray(cards) && cards.some((card) => Boolean(card) && typeof card === "object" && ["pending", "draft"].includes(String((card as { kind?: unknown }).kind)));
  } catch {
    return false;
  }
}

async function record(input: {
  customerId: string;
  siteId: string;
  opportunityId: string;
  title: string;
  verdict: RunVerdict;
  reason: string | null;
  instruction: string | null;
  question?: string | null;
  model: string | null;
  messageId?: string | null;
}): Promise<string> {
  const id = crypto.randomUUID();
  await (await db())
    .prepare(
      `INSERT INTO idea_runs (id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction, question, message_id, model, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    )
    .bind(
      id,
      input.customerId,
      input.siteId,
      input.opportunityId,
      input.title,
      input.verdict,
      input.reason,
      input.instruction,
      input.question ?? null,
      input.messageId ?? null,
      input.model,
      nowIso(),
    )
    .run();
  return id;
}

/**
 * Implement one CrawlSEO idea on the account's site.
 *
 * The autopilot checks it first (accept, adapt, hold or refuse), the check is recorded either
 * way, and only an acceptance becomes a message in the site's conversation — the same message
 * the owner would have typed. A refusal ends here: the site is never touched. A hold asks the
 * owner the one thing the idea needs and waits for the answer.
 */
export async function implementIdeaAction(
  customerId: string,
  opportunityId: string,
  expectedSiteId: string,
  returnValues: string[] = [],
): Promise<void> {
  const session = await requireAccess(customerId);
  const path = ideaPath(customerId, opportunityId);
  const result = (notice: string) => withMarketingReturn(`${path}?notice=${notice}`, returnValues);
  if (!expectedSiteId || typeof expectedSiteId !== "string" || expectedSiteId !== expectedSiteId.trim() ||
      (returnValues.length !== 0 && (returnValues.length !== 1 || returnValues[0] !== expectedSiteId))) {
    return redirect(result("destination-changed"));
  }
  const database = await db();
  const refs = await readCrawlseoRefs(database, customerId);
  const projectId = refs.project ?? undefined;
  if (!projectId) redirect(withMarketingReturn(`/c/${customerId}/opportunities?notice=no-project`, returnValues));

  const brief = await readBrief(projectId, opportunityId).catch(() => null);
  if (!brief) redirect(result("no-brief"));

  // Re-resolve the page's exact destination. A stale confirmation must not start another
  // site's check, write a run, or reach an editor.
  const site = await readSiteForPage(database, customerId, brief.pageUrl);
  if (!site) redirect(result("no-site"));
  if (site.id !== expectedSiteId) redirect(result("destination-changed"));
  if (site.status !== "ready") redirect(result("no-site"));
  // An idea without a change and a measure is not a decision yet; sending it to the webmaster
  // would be sending it our own guess at what the engine meant.
  if (!brief.action || !brief.successMeasure) redirect(result("not-ready"));

  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  const contextSiteId = crawlseoSiteRef(customerId, site.id);
  const context = refs.site(site.id) === contextSiteId ? await readSiteContext(contextSiteId).catch(() => null) : null;
  const owner = ownerRecord(await readProfile(database, customerId));

  let check: IdeaCheck;
  try {
    check = await checkIdea({
      database,
      site,
      businessName: customer?.name ?? site.name ?? site.id,
      context,
      owner,
      brief,
    });
  } catch (error) {
    if (!await reviewedDestination(database, site, brief.pageUrl)) redirect(result("destination-changed"));
    await record({
      customerId,
      siteId: site.id,
      opportunityId,
      title: brief.title,
      verdict: "failed",
      reason: error instanceof IdeaCheckFailed ? error.message : "The check could not be made, so nothing was changed.",
      instruction: null,
      model: null,
    });
    revalidatePath(ideaPath(customerId, opportunityId));
    redirect(result("check-failed"));
  }

  const reviewedSite = await reviewedDestination(database, site, brief.pageUrl);
  if (!reviewedSite) redirect(result("destination-changed"));
  if (check.verdict === "hold") {
    const question = check.question ?? check.reason;
    await record({
      customerId,
      siteId: site.id,
      opportunityId,
      title: brief.title,
      verdict: "held",
      reason: check.reason,
      instruction: null,
      question,
      model: check.model,
    });
    await askOwner(
      database,
      site.id,
      `One thing I need before I can do "${brief.title}": ${question}\n\nAnswer here, then return to the recommendation and select “Send to site editor” to try again.`,
    );
    revalidatePath(ideaPath(customerId, opportunityId));
    revalidatePath(`/c/${customerId}/site/${site.id}/edit`);
    redirect(result("needs-you"));
  }

  if (check.verdict === "refuse" || !check.instruction) {
    await record({
      customerId,
      siteId: site.id,
      opportunityId,
      title: brief.title,
      verdict: "refused",
      reason: check.reason || "It did not make sense for your business.",
      instruction: null,
      model: check.model,
    });
    revalidatePath(ideaPath(customerId, opportunityId));
    redirect(result("refused"));
  }

  // Recorded before the turn: a turn that dies still leaves the decision, and the owner can
  // see what was asked of the site.
  const runId = await record({
    customerId,
    siteId: site.id,
    opportunityId,
    title: brief.title,
    verdict: check.verdict === "accept" ? "accepted" : "adapted",
    reason: check.reason,
    instruction: check.instruction,
    model: check.model,
  });

  const started = Date.now();
  const startedIso = new Date(started - 1000).toISOString();
  try {
    await webmasterTurn(database, reviewedSite, check.instruction, session.sub);
  } catch (error) {
    console.error("[idea] turn failed", error);
    await answerIfUnanswered(database, site.id, "Sorry, something went wrong on my side and I couldn't finish. Nothing was changed on your live site. Try again in a moment.");
  }

  const asked = await first<{ id: string }>(
    database
      .prepare("SELECT id FROM chat_messages WHERE site_id = ?1 AND role = 'user' AND body = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(site.id, check.instruction),
  );
  if (asked?.id) await database.prepare("UPDATE idea_runs SET message_id = ?1 WHERE id = ?2").bind(asked.id, runId).run();

  // A turn that changed nothing saved nothing: whatever it replied, the site was not touched.
  // A draft or a held change is not a failure: its message carries a draft or pending card, with no
  // snapshot because nothing went live. Only when there is neither a snapshot (a publish) nor such
  // a card did the turn really change nothing.
  const reply = await first<{ body: string; snapshot_id: string | null; cards_json: string | null }>(
    database
      .prepare("SELECT body, snapshot_id, cards_json FROM chat_messages WHERE site_id = ?1 AND role = 'assistant' AND created_at >= ?2 ORDER BY rowid DESC LIMIT 1")
      .bind(site.id, startedIso),
  );
  if (!reply?.snapshot_id) {
    const held =
      hasPendingCard(reply?.cards_json) ||
      Boolean(
        await database
          .prepare("SELECT id FROM pending_changes WHERE site_id = ?1 AND status = 'pending' AND created_at >= ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1")
          .bind(site.id, startedIso)
          .first<{ id: string }>(),
      );
    if (held) {
      const said = (reply?.body ?? "the change is ready").split("\n")[0]?.slice(0, 200) ?? "the change is ready";
      await recordStep(database, {
        runId,
        customerId,
        siteId: site.id,
        kind: "sent",
        verdict: "awaiting approval",
        detail: `Ready for you to publish: ${said}`,
        instruction: check.instruction,
        messageId: asked?.id ?? null,
        model: check.model,
      });
      await setStatus(
        database,
        runId,
        "awaiting-approval",
        "The change is ready as a draft. Nothing is live until you publish it in Content.",
        0,
      );
      revalidatePath(ideaPath(customerId, opportunityId));
      revalidatePath(`/c/${customerId}/site/${site.id}/edit`);
      return redirect(result("awaiting-approval"));
    }
    const said = (reply?.body ?? "it answered nothing").split("\n")[0]?.slice(0, 200) ?? "it answered nothing";
    await database.prepare("UPDATE idea_runs SET verdict = 'failed', reason = ?1 WHERE id = ?2").bind(`nothing went live: ${said}`, runId).run();
    revalidatePath(ideaPath(customerId, opportunityId));
    return redirect(result("turn-failed"));
  }

  // Then the same second look the programmatic lane makes: read the site, and correct it once.
  const settled = await settleChange({
    database,
    site,
    customerId,
    runId,
    title: brief.title,
    instruction: check.instruction,
    businessName: customer?.name ?? site.name ?? site.id,
    context,
    owner,
    pageUrl: brief.pageUrl,
  });

  revalidatePath(ideaPath(customerId, opportunityId));
  revalidatePath(`/c/${customerId}/site/${site.id}/edit`);
  revalidatePath(`/c/${customerId}/autopilot`);
  redirect(result(settled.state));
}
