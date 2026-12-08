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
}): Promise<Settled> {
  const { database, site, customerId, runId } = input;
  const look = async (correction: string | null): Promise<Verification | null> => {
    try {
      return await verifyChange({
        database,
        site,
        businessName: input.businessName,
        context: input.context,
        owner: input.owner,
        instruction: input.instruction,
        correction,
      });
    } catch (error) {
      console.error("[autopilot] second look failed", error);
      return null;
    }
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
  if (first) await note(first);

  if (!first) {
    // It went live and could not be checked: not a failure, but not "verified" either.
    return { state: "implemented", reason: null, corrections: 0, instruction: input.instruction };
  }
  if (first.verdict === "done") {
    await setStatus(database, runId, "verified", first.reason, 0);
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "verified",
      detail: "Checked after it went live: the change is right.",
    });
    return { state: "verified", reason: first.reason, corrections: 0, instruction: input.instruction };
  }

  // Wrong. A correction may only say what the words say; when it could not be backed up, the
  // owner is asked instead of the fact being invented.
  const correction = first.correction;
  if (!correction) {
    await setStatus(database, runId, "unresolved", first.reason, 0);
    await askOwner(
      database,
      site.id,
      `I did "${input.title}" and then checked it, and something is wrong: ${first.reason}\n\nI have not changed it again — tell me what it should say and I'll put it right.`,
    );
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "unresolved",
      detail: `Not right, and no correction was sent: ${first.reason}`,
    });
    return { state: "unresolved", reason: first.reason, corrections: 0, instruction: input.instruction };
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
      model: first.model,
    });
  } catch (error) {
    const reason = `the correction could not be made: ${error instanceof Error ? error.message : String(error)}`;
    await setStatus(database, runId, "unresolved", reason, 1);
    await askOwner(database, site.id, `I did "${input.title}", found a mistake, and could not correct it: ${reason}\n\nTell me what it should say and I'll finish it.`);
    await recordStep(database, { runId, customerId, siteId: site.id, kind: "settled", verdict: "unresolved", detail: reason });
    return { state: "unresolved", reason, corrections: 1, instruction: correction };
  }

  const after = await look(correction);
  if (after) await note(after);
  if (after?.verdict === "done") {
    const reason = after.reason || first.reason;
    await setStatus(database, runId, "corrected", reason, 1);
    await recordStep(database, {
      runId,
      customerId,
      siteId: site.id,
      kind: "settled",
      verdict: "corrected",
      detail: "Checked, corrected, and checked again: the change is right.",
    });
    return { state: "corrected", reason, corrections: 1, instruction: correction };
  }

  const reason = after?.reason ?? "the correction was sent but the result could not be checked";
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
