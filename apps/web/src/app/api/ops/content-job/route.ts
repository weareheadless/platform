/**
 * Operator only: run one content request now.
 *
 *   POST /api/ops/content-job
 *   Authorization: Bearer <OPS_TOKEN>
 *   { customerId, contentKind, instruction, subject?, locales?, destinationRef?, delivery?,
 *     schedule?, target? }
 *
 * The same path the Jobs screen takes — create, claim one manual occurrence, enqueue — so an
 * operator trigger and the owner's "Run now" cannot drift apart. It answers with the ids and
 * returns at once: the work runs on the queue, and the job's execution is the record.
 *
 * It is not a tenant mechanism. Any customer id goes through the same validation and the same
 * mapping holds as the button does; nothing here names a destination, a token or a tenant.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import {
  claimManualOccurrence,
  contentJobQueue,
  ContentJobError,
  createContentJob,
  dispatchContentJob,
  type CreateContentJobInput,
} from "@/lib/content-jobs";

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) {
    return new Response("Forbidden", { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as Partial<CreateContentJobInput> & { createdBy?: string };
  if (!body.customerId || !body.contentKind || !body.instruction) {
    return Response.json({ error: "customerId, contentKind and instruction are required" }, { status: 400 });
  }

  const database = await db();
  try {
    const job = await createContentJob(database, {
      customerId: body.customerId,
      contentKind: body.contentKind,
      instruction: body.instruction,
      subject: body.subject ?? null,
      locales: body.locales,
      // An empty destination is the artifact-only shape: the draft is the product.
      destinationRef: body.destinationRef ?? "",
      target: body.target ?? null,
      schedule: body.schedule ?? null,
      delivery: body.delivery ?? "draft",
      createdBy: body.createdBy ?? "operator",
    });
    const claimed = await claimManualOccurrence(database, body.customerId, job.id);
    if (!claimed) {
      return Response.json({ jobId: job.id, executionId: null, enqueued: false }, { status: 409 });
    }
    const dispatched =
      claimed.created ? await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue()) : "queued";
    return Response.json({ jobId: job.id, executionId: claimed.run.id, enqueued: dispatched === "queued" });
  } catch (error) {
    if (error instanceof ContentJobError) {
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    console.error("[ops] content job", error);
    return Response.json({ error: "the job could not be created" }, { status: 500 });
  }
}
