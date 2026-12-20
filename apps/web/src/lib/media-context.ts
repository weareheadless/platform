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

export async function buildMediaContext(deps: MediaContextDeps): Promise<string> {
  let listed: SiteMedia[];
  try {
    listed = parseSiteMedia(await deps.list());
  } catch (error) {
    return `--- Site media library ---\nmedia list unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
  const newest = listed.slice(0, MEDIA_CONTEXT_LIMIT);
  let analysis = new Map<string, MediaAnalysis>();
  let analysisUnavailable = false;
  try {
    analysis = await deps.readAnalysis(newest.map((item) => item.id));
  } catch (error) {
    analysisUnavailable = true;
    console.error("[media-context] analysis records unavailable", error);
  }
  const now = (deps.now ?? new Date()).getTime();
  const lines: string[] = [];
  for (const item of newest) {
    const analyzed = analysis.get(item.id);
    const recent = item.uploadedAt && Number.isFinite(Date.parse(item.uploadedAt))
      && now - Date.parse(item.uploadedAt) <= 60 * 60_000 && now >= Date.parse(item.uploadedAt);
    const details = [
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
      analysisUnavailable ? "analysis record unavailable" : analyzed?.status === "done" ? null : "not analysed yet",
    ].filter(Boolean);
    const stalePending = analyzed?.status === "pending" && analyzed.updated_at
      && now - Date.parse(analyzed.updated_at) >= MEDIA_ANALYSIS_LEASE_MS;
    if (!analysisUnavailable && (!analyzed
      || (analyzed.status === "failed" && analyzed.attempts < MEDIA_ANALYSIS_MAX_ATTEMPTS)
      || stalePending)) {
      await deps.enqueue(item.id).catch((error) => console.error(`[media-context] could not enqueue ${item.id}`, error));
    }
    lines.push(`- ${details.join("; ")}`);
  }
  const header = `--- Site media library (newest ${newest.length}${listed.length > newest.length ? ` of ${listed.length}; list bounded at ${MEDIA_CONTEXT_LIMIT}` : ""}) ---`;
  return [header, ...lines].join("\n");
}

export async function readMediaAnalysis(database: D1Database, siteId: string, ids: string[]): Promise<Map<string, MediaAnalysis>> {
  if (!ids.length) return new Map();
  const rows = await database.prepare(
    `SELECT media_id, status, attempts, suggested_name, alt_json, description, updated_at
       FROM media_analysis WHERE site_id = ?1 AND media_id IN (${ids.map(() => "?").join(",")})`,
  ).bind(siteId, ...ids).all<MediaAnalysis & { media_id: string }>();
  return new Map(rows.results.map((row) => [row.media_id, row]));
}
