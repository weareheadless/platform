/**
 * The second half of an action: check what the webmaster actually did, and correct it once.
 *
 * The turn is not the end. A webmaster that says it is done is not evidence, and the wording it
 * chose is not always the wording it was given — so the site is read again, and a wrong result
 * gets one correction message. Both the programmatic lane and the "Implement it" button settle
 * here, so the two paths cannot drift apart.
 *
 * Every step is written to `autopilot_steps` as it happens, so the dashboard shows what was
 * tried, in order, even when the last step is "I could not fix it".
 */
import type { SiteContext } from "./crawlseo";
import type { D1Database } from "./d1";
import type { SiteRow } from "./sites";
import { recordStep, setStatus } from "./autopilot-log";
import { reportSettledWork } from "./autopilot-report";
import { verifyChange, type OwnerRecord, type Verification } from "./idea-implement";
import { askOwner, webmasterTurn } from "./webmaster";

export type Settled = {
  state: "verified" | "corrected" | "unresolved" | "implemented";
  /** What the check found, in the owner's words. */
  reason: string | null;
  corrections: number;
  /** The instruction actually sent last (the correction, when there was one). */
  instruction: string;
};

export async function settleChange(input: {
  database: D1Database;
  site: SiteRow;
  customerId: string;
  runId: string;
  title: string;
  instruction: string;
  businessName: string;
  context: SiteContext | null;
  /** The owner's own record, so the correction may only say what they allowed to be said. */
  owner?: OwnerRecord | null;
  /** The page the idea names, reported back to CrawlSEO as the work's locator. */
  pageUrl?: string | null;
}): Promise<Settled> {
  const { database, site, customerId, runId } = input;
  /* Tell CrawlSEO what the platform did once the turn has settled on a result. A report is
     never allowed to change the settled outcome: a CrawlSEO failure is logged by the reporter
     and the owner still sees what happened on the site. An unresolved turn reports nothing. */
  const report = async (state: Settled["state"], reason: string | null): Promise<void> => {
    if (state === "unresolved") return;
    await reportSettledWork({
      database,
      customerId,
      runId,
      site,
      state,
      reason,
      instruction: input.instruction,
      title: input.title,
      pageUrl: input.pageUrl ?? null,
    });
  };
  /* The look itself can fail — the site's read tools time out under load, and that is nothing to
     do with what the webmaster wrote. It is retried once, and when it still cannot be made the
     caller records that instead of returning a run that looks checked. */
  const look = async (correction: string | null): Promise<{ verification: Verification | null; error: string | null }> => {
    let error: string | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const verification = await verifyChange({
          database,
          site,
          businessName: input.businessName,
          context: input.context,
          owner: input.owner,
          instruction: input.instruction,
          correction,
        });
        return { verification, error: null };
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        console.error("[autopilot] second look failed", error);
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
    return { verification: null, error };
  };
  const note = async (result: Verification): Promise<void> => {
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "checked",
      verdict: result.verdict,
      detail: result.reason || (result.verdict === "done" ? "The change is on the site." : "The change is not right."),
      instruction: result.correction,
      model: result.model,
    });
  };

  const first = await look(null);
  const seen = first.verification;
  if (seen) await note(seen);

  if (!seen) {
    // It went live and could not be checked: not a failure, but not "verified" either. The reason
    // is written down, because a run left at "implemented" with no step reads as if the check
    // passed — the dashboard would show the change as confirmed.
    const detail = `The second look could not be made, so the change is not confirmed: ${first.error ?? "the check failed"}`.slice(0, 300);
    await setStatus(database, runId, "implemented", null, 0);
    await recordStep(database, { runId, customerId, siteId: site.id, kind: "checked", verdict: "unchecked", detail });
    await report("implemented", detail);
    return { state: "implemented", reason: detail, corrections: 0, instruction: input.instruction };
  }
  if (seen.verdict === "done") {
    await setStatus(database, runId, "verified", seen.reason, 0);
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "verified",
      detail: "Checked after it went live: the change is right.",
    });
    await report("verified", seen.reason);
    return { state: "verified", reason: seen.reason, corrections: 0, instruction: input.instruction };
  }

  // Wrong. A correction may only say what the words say; when it could not be backed up, the
  // owner is asked instead of the fact being invented.
  const correction = seen.correction;
  if (!correction) {
    await setStatus(database, runId, "unresolved", seen.reason, 0);
    await askOwner(
      database,
      site.id,
      `I did "${input.title}" and then checked it, and something is wrong: ${seen.reason}\n\nI have not changed it again — tell me what it should say and I'll put it right.`,
    );
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "unresolved",
      detail: `Not right, and no correction was sent: ${seen.reason}`,
    });
    return { state: "unresolved", reason: seen.reason, corrections: 0, instruction: input.instruction };
  }

  try {
    await webmasterTurn(database, site, correction, "autopilot");
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "corrected",
      verdict: "sent",
      detail: `Correction sent to the webmaster: ${correction}`,
      instruction: correction,
      model: seen.model,
    });
  } catch (error) {
    const reason = `the correction could not be made: ${error instanceof Error ? error.message : String(error)}`;
    await setStatus(database, runId, "unresolved", reason, 1);
    await askOwner(database, site.id, `I did "${input.title}", found a mistake, and could not correct it: ${reason}\n\nTell me what it should say and I'll finish it.`);
    await recordStep(database, { runId, customerId, siteId: site.id, kind: "settled", verdict: "unresolved", detail: reason });
    return { state: "unresolved", reason, corrections: 1, instruction: correction };
  }

  const after = await look(correction);
  if (after.verification) await note(after.verification);
  if (after.verification?.verdict === "done") {
    const reason = after.verification.reason || seen.reason;
    await setStatus(database, runId, "corrected", reason, 1);
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "corrected",
      detail: "Checked, corrected, and checked again: the change is right.",
    });
    await report("corrected", reason);
    return { state: "corrected", reason, corrections: 1, instruction: correction };
  }

  const reason = after.verification?.reason
    ?? `the correction was sent but the result could not be checked${after.error ? `: ${after.error}` : ""}`;
  await setStatus(database, runId, "unresolved", reason, 1);
  await askOwner(database, site.id, `I did "${input.title}", checked it, corrected it, and it is still not right: ${reason}\n\nTell me what it should say and I'll finish it.`);
  await recordStep(database, {
    runId,
    customerId,
    siteId: site.id,
    kind: "settled",
    verdict: "unresolved",
    detail: `Not right, and not fixed: ${reason}`,
  });
  return { state: "unresolved", reason, corrections: 1, instruction: correction };
}
