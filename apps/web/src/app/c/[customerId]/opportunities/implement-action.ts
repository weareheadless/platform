"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { recordStep, setStatus } from "@/lib/autopilot-log";
import { settleChange } from "@/lib/autopilot-settle";
import { readBrief, readSiteContext, type SiteContext } from "@/lib/crawlseo";
import { db, first, nowIso } from "@/lib/db";
import { IdeaCheckFailed, checkIdea, type IdeaCheck } from "@/lib/idea-implement";
import { ownerRecord, readProfile } from "@/lib/profile";
import { readSiteForPage } from "@/lib/sites";
import { readBindings } from "@/lib/views";
import { answerIfUnanswered, askOwner, webmasterTurn } from "@/lib/webmaster";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";

const ideaPath = (customerId: string, opportunityId: string) => `/c/${customerId}/opportunities/${opportunityId}`;
const ideaRedirect = (customerId: string, opportunityId: string, notice: string, siteId?: string) =>
  `${ideaPath(customerId, opportunityId)}?notice=${encodeURIComponent(notice)}${siteId ? `&siteId=${encodeURIComponent(siteId)}` : ""}`;

type RunVerdict = "accepted" | "adapted" | "held" | "refused" | "failed";

/** The reason recorded when no site can be identified for the idea's page. */
function noSiteReason(pageUrl: string | null | undefined): string {
  if (!pageUrl) return "Could not identify the site: this idea names no page, so nothing was changed.";
  try {
    const host = new URL(pageUrl).host.toLowerCase();
    return `No live site under that address (${host}), so nothing was changed.`;
  } catch {
    return "Could not identify the site: the idea's page address could not be read, so nothing was changed.";
  }
}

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
export async function implementIdeaAction(customerId: string, opportunityId: string, localSiteId?: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const localSites = await database.prepare("SELECT id FROM sites WHERE customer_id = ?1").bind(customerId).all<{ id: string }>();
  const selected = resolveDashboardSiteSelection((localSites.results ?? []).map((site) => site.id), localSiteId);
  if (!selected.ok) redirect(ideaRedirect(customerId, opportunityId, "select-site", localSiteId));
  const selectedSiteId = selected.siteId ?? undefined;
  const refs = await readCrawlseoRefs(database, customerId);
  const projectId = refs.project ?? undefined;
  const resolvedRef = refs.site(selected.siteId);
  const contextSiteId = selected.siteId && resolvedRef === projectId ? null : resolvedRef;
  if (!projectId) redirect(`/c/${customerId}/opportunities?notice=no-project`);

  const siteRef = contextSiteId;
  if (!siteRef) redirect(ideaRedirect(customerId, opportunityId, "no-site", selectedSiteId));
  const brief = await readBrief(projectId, opportunityId, siteRef).catch(() => null);
  if (!brief) redirect(ideaRedirect(customerId, opportunityId, "no-brief", selectedSiteId));

  // The site that serves the page the idea is about, not simply the newest one. When no site
  // serves that address (or the address is missing or unreadable), nothing is sent to any site.
  const site = await readSiteForPage(database, customerId, brief.pageUrl);
  if (!site) {
    await record({
      customerId,
      // No site was identified; the empty id keeps the decision without pointing at another site.
      siteId: "",
      opportunityId,
      title: brief.title,
      verdict: "failed",
      reason: noSiteReason(brief.pageUrl),
      instruction: null,
      model: null,
    });
    revalidatePath(ideaPath(customerId, opportunityId));
    return redirect(ideaRedirect(customerId, opportunityId, "no-site", selectedSiteId));
  }
  if (refs.site(site.id) !== siteRef) redirect(ideaRedirect(customerId, opportunityId, "no-site", selectedSiteId));
  if (site.status !== "ready") redirect(ideaRedirect(customerId, opportunityId, "no-site", selectedSiteId));
  // An idea without a change and a measure is not a decision yet; sending it to the webmaster
  // would be sending it our own guess at what the engine meant.
  if (!brief.action || !brief.successMeasure) redirect(ideaRedirect(customerId, opportunityId, "not-ready", selectedSiteId));

  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  let context: SiteContext | null = null;
  if (contextSiteId) context = await readSiteContext(contextSiteId).catch(() => null);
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
    redirect(ideaRedirect(customerId, opportunityId, "check-failed", selectedSiteId));
  }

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
      `One thing I need before I can do "${brief.title}": ${question}\n\nAnswer here and I'll pick it up.`,
    );
    revalidatePath(ideaPath(customerId, opportunityId));
    revalidatePath(`/c/${customerId}/site/${site.id}/edit`);
    redirect(ideaRedirect(customerId, opportunityId, "needs-you", selectedSiteId));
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
    redirect(ideaRedirect(customerId, opportunityId, "refused", selectedSiteId));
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
    await webmasterTurn(database, site, check.instruction, session.sub);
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
      return redirect(ideaRedirect(customerId, opportunityId, "awaiting-approval", selectedSiteId));
    }
    const said = (reply?.body ?? "it answered nothing").split("\n")[0]?.slice(0, 200) ?? "it answered nothing";
    await database.prepare("UPDATE idea_runs SET verdict = 'failed', reason = ?1 WHERE id = ?2").bind(`nothing went live: ${said}`, runId).run();
    revalidatePath(ideaPath(customerId, opportunityId));
    return redirect(ideaRedirect(customerId, opportunityId, "turn-failed", selectedSiteId));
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
  redirect(ideaRedirect(customerId, opportunityId, settled.state === "implemented" ? "implemented" : settled.state, selectedSiteId));
}
