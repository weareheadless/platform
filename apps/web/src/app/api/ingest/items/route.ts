import { NextResponse } from "next/server";
import { ItemsBody, type ItemsBody as ItemsBodyType } from "@platform/contracts/content";

import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import type { D1PreparedStatement } from "@/lib/d1";
import { authorizedIngest, sha256Hex } from "@/lib/ingest-auth";
import { customerKeyResolver } from "@/lib/ingest-customer-key";

const STATEMENTS_PER_BATCH = 100;

/**
 * Content items from the collector. Same token and the same upsert-on-(source, source_ref) as
 * runs, so re-sending is safe. A link check already recorded is kept when a body omits it.
 */
export async function POST(request: Request): Promise<Response> {
  if (!(await authorizedIngest(request, await setting("INGEST_TOKEN")))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: ItemsBodyType;
  try {
    body = ItemsBody.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: "Invalid items body", issues: error instanceof Error ? error.message.slice(0, 4000) : "unparseable" },
      { status: 400 },
    );
  }

  const database = await db();
  const customerOf = await customerKeyResolver(database);

  const statements: D1PreparedStatement[] = [];
  let unmapped = 0;
  const observedAt = new Date().toISOString();

  for (const item of body.items) {
    const key = `${item.customerKey.system}:${item.customerKey.value}`;
    const customerId = customerOf(item.customerKey);
    if (!customerId) unmapped += 1;
    const id = await sha256Hex(`${body.source}:${item.sourceRef}`);
    statements.push(
      database
        .prepare(
          `INSERT INTO items (id, customer_id, customer_key, lane_id, kind, state, title, body, media_url, media_kind,
                              link_url, link_status, link_location, action_url, reason, channel, locale, happened_at,
                              notes, source, source_ref, observed_at, content_hash, content_revision,
                              content_publish, external_id, external_updated_at, group_key, preview_text, published_at)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29,?30)
           ON CONFLICT (source, source_ref) DO UPDATE SET
             customer_id = excluded.customer_id, customer_key = excluded.customer_key, lane_id = excluded.lane_id,
             kind = excluded.kind, state = excluded.state, title = excluded.title, body = excluded.body,
             media_url = excluded.media_url, media_kind = excluded.media_kind, link_url = excluded.link_url,
             link_status = COALESCE(excluded.link_status, items.link_status),
             link_location = CASE WHEN excluded.link_status IS NULL THEN items.link_location ELSE excluded.link_location END,
             action_url = excluded.action_url, reason = excluded.reason, channel = excluded.channel,
             locale = excluded.locale, happened_at = excluded.happened_at, notes = excluded.notes,
             observed_at = excluded.observed_at, content_hash = excluded.content_hash,
             content_revision = excluded.content_revision, content_publish = excluded.content_publish,
             external_id = excluded.external_id, external_updated_at = excluded.external_updated_at,
             group_key = excluded.group_key, preview_text = excluded.preview_text,
             published_at = excluded.published_at`,
        )
        .bind(
          id,
          customerId,
          key,
          item.lane,
          item.kind,
          item.state,
          item.title ?? null,
          item.body ?? null,
          item.mediaUrl ?? null,
          item.mediaKind ?? null,
          item.linkUrl ?? null,
          item.linkStatus ?? null,
          item.linkLocation ?? null,
          item.actionUrl ?? null,
          item.reason ?? null,
          item.channel ?? null,
          item.locale ?? null,
          item.happenedAt ?? null,
          JSON.stringify(item.notes),
          body.source,
          item.sourceRef,
          observedAt,
          item.contentHash ?? null,
          item.contentRevision ?? null,
          item.contentPublish == null ? null : item.contentPublish ? 1 : 0,
          item.externalId ?? null,
          item.externalUpdatedAt ?? null,
          item.groupKey ?? null,
          item.previewText ?? null,
          item.publishedAt ?? null,
        ),
    );
  }

  for (let index = 0; index < statements.length; index += STATEMENTS_PER_BATCH) {
    await database.batch(statements.slice(index, index + STATEMENTS_PER_BATCH));
  }

  return NextResponse.json({ upserted: body.items.length, unmapped });
}
