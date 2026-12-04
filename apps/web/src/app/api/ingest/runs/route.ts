import { NextResponse } from "next/server";
import { IngestBody, type IngestBody as IngestBodyType } from "@platform/contracts/ingest";

import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import type { D1PreparedStatement } from "@/lib/d1";

/** D1 rejects an oversized batch; the contract caps a request at 500 runs and we chunk anyway. */
const STATEMENTS_PER_BATCH = 120;

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function sha256Hex(value: string): Promise<string> {
  return [...(await digest(value))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function authorized(request: Request, expected: string | undefined): Promise<boolean> {
  const header = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!expected || !header) return false;
  const a = await digest(header);
  const b = await digest(expected);
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

export async function POST(request: Request): Promise<Response> {
  if (!(await authorized(request, await setting("INGEST_TOKEN")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: IngestBodyType;
  try {
    body = IngestBody.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: "Invalid ingest body", issues: error instanceof Error ? error.message.slice(0, 4000) : "unparseable" },
      { status: 400 },
    );
  }

  const database = await db();
  const bindings = await database
    .prepare("SELECT system, value, customer_id FROM bindings")
    .all<{ system: string; value: string; customer_id: string }>();
  const customers = new Map(bindings.results.map((row) => [`${row.system}:${row.value}`, row.customer_id]));

  const statements: D1PreparedStatement[] = [];
  let unmapped = 0;

  for (const run of body.runs) {
    const key = `${run.customerKey.system}:${run.customerKey.value}`;
    const customerId = customers.get(key) ?? null;
    if (!customerId) unmapped += 1;
    const id = await sha256Hex(`${body.source}:${run.sourceRef}`);
    const observedAt = new Date().toISOString();

    statements.push(
      database
        .prepare(
          `INSERT INTO runs (id, customer_id, customer_key, lane_id, stage, status, started_at, finished_at,
                             trigger, summary, error_code, error_detail, cost_micros, source, source_ref, raw, observed_at)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
           ON CONFLICT (source, source_ref) DO UPDATE SET
             customer_id = excluded.customer_id, customer_key = excluded.customer_key,
             lane_id = excluded.lane_id, stage = excluded.stage, status = excluded.status,
             started_at = excluded.started_at, finished_at = excluded.finished_at,
             trigger = excluded.trigger, summary = excluded.summary,
             error_code = excluded.error_code, error_detail = excluded.error_detail,
             cost_micros = excluded.cost_micros, raw = excluded.raw, observed_at = excluded.observed_at`,
        )
        .bind(
          id,
          customerId,
          key,
          run.lane,
          run.stage,
          run.status,
          run.startedAt ?? null,
          run.finishedAt ?? null,
          run.trigger,
          run.summary ?? null,
          run.errorCode ?? null,
          run.errorDetail ?? null,
          run.costMicros ?? null,
          body.source,
          run.sourceRef,
          run.raw ?? null,
          observedAt,
        ),
    );

    const keys: string[] = [];
    for (const artifact of run.artifacts) {
      const artifactKey = await sha256Hex(`${artifact.kind}:${artifact.url ?? ""}:${artifact.externalId ?? ""}`);
      keys.push(artifactKey);
      // A live check already recorded is never wiped by a body that does not carry one.
      statements.push(
        database
          .prepare(
            `INSERT INTO run_artifacts (run_id, artifact_key, kind, label, url, external_id, live_status, live_location, checked_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT (run_id, artifact_key) DO UPDATE SET
               label = excluded.label, url = excluded.url, external_id = excluded.external_id,
               live_status = COALESCE(excluded.live_status, run_artifacts.live_status),
               live_location = COALESCE(excluded.live_location, run_artifacts.live_location),
               checked_at = COALESCE(excluded.checked_at, run_artifacts.checked_at)`,
          )
          .bind(
            id,
            artifactKey,
            artifact.kind,
            artifact.label ?? null,
            artifact.url ?? null,
            artifact.externalId ?? null,
            artifact.liveStatus ?? null,
            artifact.liveLocation ?? null,
            artifact.checkedAt ?? null,
          ),
      );
    }

    const placeholders = keys.map((_, index) => `?${index + 2}`).join(",");
    statements.push(
      keys.length === 0
        ? database.prepare("DELETE FROM run_artifacts WHERE run_id = ?1").bind(id)
        : database
            .prepare(`DELETE FROM run_artifacts WHERE run_id = ?1 AND artifact_key NOT IN (${placeholders})`)
            .bind(id, ...keys),
    );
  }

  for (let index = 0; index < statements.length; index += STATEMENTS_PER_BATCH) {
    await database.batch(statements.slice(index, index + STATEMENTS_PER_BATCH));
  }

  return NextResponse.json({ upserted: body.runs.length, unmapped });
}
