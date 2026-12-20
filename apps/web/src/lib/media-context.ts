import type { D1Database } from "./d1";

export const MEDIA_CONTEXT_LIMIT = 20;
export const MEDIA_ANALYSIS_MAX_ATTEMPTS = 3;
export const MEDIA_ANALYSIS_LEASE_MS = 30 * 60_000;

export type SiteMedia = {
  id: string;
  storageKey?: string;
  filename?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  alt?: string | null;
  description?: string | null;
  uploadedAt?: string | null;
};

export type MediaAnalysis = {
  status: "pending" | "done" | "failed";
  attempts: number;
  updated_at?: string;
  suggested_name: string | null;
  alt_json: string | null;
  description: string | null;
};

export type MediaContextDeps = {
  list(): Promise<unknown>;
  readAnalysis(ids: string[]): Promise<Map<string, MediaAnalysis>>;
  enqueue(id: string): Promise<void>;
  now?: Date;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" ? value as Record<string, unknown> : null;

export function parseSiteMedia(value: unknown): SiteMedia[] {
  const root = record(value);
  const candidates = Array.isArray(value) ? value
    : Array.isArray(root?.files) ? root.files
      : Array.isArray(root?.items) ? root.items
        : Array.isArray(root?.media) ? root.media : [];
  return candidates.flatMap((raw) => {
    const item = record(raw);
    if (!item || typeof item.id !== "string" || !item.id) return [];
    const meta = record(item.meta);
    const str = (...values: unknown[]) => values.find((v): v is string => typeof v === "string" && !!v);
    const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
    return [{
      id: item.id,
      storageKey: str(item.storageKey, meta?.storageKey),
      filename: str(item.filename, item.name),
      mimeType: str(item.mimeType, item.mime_type),
      width: num(item.width),
      height: num(item.height),
      alt: typeof item.alt === "string" ? item.alt : null,
      description: str(item.description, item.caption) ?? null,
      uploadedAt: str(item.uploadedAt, item.createdAt, item.created_at) ?? null,
    }];
  });
}

export type MediaInventory = {
  /** Everything the live list reported this read. */
  listed: SiteMedia[];
  /** The newest items whose analysis was read and whose details fit the context. */
  newest: SiteMedia[];
  analysis: Map<string, MediaAnalysis>;
  /** True when the stored analysis could not be read; absence then means unknown, not unanalysed. */
  analysisUnavailable: boolean;
  now: Date;
};

/**
 * The live library, read once: the list, the stored analysis for its newest items, and a lazy
 * enqueue for anything not yet analysed. The context block and a media lookup both start here, so
 * they answer from the same inventory and the same `media_list` call.
 *
 * The list call is allowed to fail here; the caller decides whether that is a missing context
 * block or a lookup that has to say it could not read the library.
 */
export async function readMediaInventory(deps: MediaContextDeps): Promise<MediaInventory> {
  const listed = parseSiteMedia(await deps.list());
  const newest = listed.slice(0, MEDIA_CONTEXT_LIMIT);
  let analysis = new Map<string, MediaAnalysis>();
  let analysisUnavailable = false;
  try {
    analysis = await deps.readAnalysis(newest.map((item) => item.id));
  } catch (error) {
    analysisUnavailable = true;
    console.error("[media-context] analysis records unavailable", error);
  }
  const now = deps.now ?? new Date();
  const nowMs = now.getTime();
  // The queue send is not the analysis: one send per item, all at once, so a library of twenty new
  // photos costs one round of queue calls rather than twenty sequential waits in front of the turn.
  const toEnqueue = analysisUnavailable ? [] : newest.filter((item) => {
    const analyzed = analysis.get(item.id);
    const stalePending = analyzed?.status === "pending" && analyzed.updated_at
      && nowMs - Date.parse(analyzed.updated_at) >= MEDIA_ANALYSIS_LEASE_MS;
    return !analyzed
      || (analyzed.status === "failed" && analyzed.attempts < MEDIA_ANALYSIS_MAX_ATTEMPTS)
      || Boolean(stalePending);
  }).map((item) => item.id);
  await Promise.all(toEnqueue.map((mediaId) =>
    deps.enqueue(mediaId).catch((error) => console.error(`[media-context] could not enqueue ${mediaId}`, error))));
  return { listed, newest, analysis, analysisUnavailable, now };
}

function mediaDetails(inventory: MediaInventory, item: SiteMedia): string[] {
  const analyzed = inventory.analysis.get(item.id);
  const now = inventory.now.getTime();
  const recent = item.uploadedAt && Number.isFinite(Date.parse(item.uploadedAt))
    && now - Date.parse(item.uploadedAt) <= 60 * 60_000 && now >= Date.parse(item.uploadedAt);
  return [
    item.id,
    item.storageKey ? `storageKey=${item.storageKey}` : null,
    item.filename ? `file=${item.filename}` : null,
    item.mimeType,
    item.width && item.height ? `${item.width}x${item.height}` : null,
    item.uploadedAt ? `uploaded=${item.uploadedAt}` : null,
    item.alt ? `alt=${JSON.stringify(item.alt)}` : "alt=(none)",
    recent ? "uploaded in the last hour" : null,
    analyzed?.status === "done" ? `suggested=${analyzed.suggested_name ?? "(none)"}` : null,
    analyzed?.status === "done" ? `description=${analyzed.description ?? "(none)"}` : null,
    analyzed?.status === "done" && analyzed.alt_json ? `language alts=${analyzed.alt_json}` : null,
    inventory.analysisUnavailable ? "analysis record unavailable" : analyzed?.status === "done" ? null : "not analysed yet",
  ].filter((entry): entry is string => Boolean(entry));
}

/** The context block's lines, from an inventory already read. */
export function mediaContextLines(inventory: MediaInventory): string[] {
  const header = `--- Site media library (newest ${inventory.newest.length}${inventory.listed.length > inventory.newest.length ? ` of ${inventory.listed.length}; list bounded at ${MEDIA_CONTEXT_LIMIT}` : ""}) ---`;
  return [header, ...inventory.newest.map((item) => `- ${mediaDetails(inventory, item).join("; ")}`)];
}

export async function buildMediaContext(deps: MediaContextDeps): Promise<string> {
  let inventory: MediaInventory;
  try {
    inventory = await readMediaInventory(deps);
  } catch (error) {
    return `--- Site media library ---\nmedia list unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
  return mediaContextLines(inventory).join("\n");
}

export async function readMediaAnalysis(database: D1Database, siteId: string, ids: string[]): Promise<Map<string, MediaAnalysis>> {
  if (!ids.length) return new Map();
  const rows = await database.prepare(
    `SELECT media_id, status, attempts, suggested_name, alt_json, description, updated_at
       FROM media_analysis WHERE site_id = ?1 AND media_id IN (${ids.map((_, index) => `?${index + 2}`).join(",")})`,
  ).bind(siteId, ...ids).all<MediaAnalysis & { media_id: string }>();
  return new Map(rows.results.map((row) => [row.media_id, row]));
}
