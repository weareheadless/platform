import type { D1Database } from "./d1";
import { siteMcpToken, type SiteRow } from "./sites";
import { mcp } from "./site-mcp";
import { llmSession } from "./llm";
import { MEDIA_ANALYSIS_LEASE_MS } from "./media-context";

export const MEDIA_ANALYSIS_MAX_ATTEMPTS = 3;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

type MediaRecord = {
  id?: string;
  storageKey?: string;
  filename?: string;
  mimeType?: string;
  alt?: string | null;
  width?: number;
  height?: number;
  meta?: { storageKey?: string };
};

export type MediaAnalysisResult = {
  suggestedName: string;
  alt: Record<string, string>;
  description: string;
};

export type AnalysisDeps = {
  media(id: string): Promise<MediaRecord>;
  image(storageKey: string): Promise<{ mime: string; bytes: Uint8Array }>;
  analyze(input: { mime: string; bytes: Uint8Array; filename: string; language: string }): Promise<{ result: MediaAnalysisResult; model: string }>;
  update(id: string, alt: string): Promise<void>;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" ? value as Record<string, unknown> : null;

function mcpText(result: unknown): string {
  const root = asRecord(result);
  if (root?.isError) throw new Error(String((root.content as { text?: string }[] | undefined)?.map((part) => part.text ?? "").join(" ") || "EmDash MCP call failed"));
  const text = ((root?.content as { text?: string }[] | undefined) ?? []).map((part) => part.text ?? "").join("\n");
  if (!text) throw new Error("EmDash MCP returned no media data");
  return text;
}

function parseMcpJson(value: unknown): unknown {
  const text = mcpText(value);
  try { return JSON.parse(text); } catch { throw new Error("EmDash MCP returned unreadable media data"); }
}

function slugName(suggestion: string, filename: string): string {
  const extension = filename.match(/\.[a-z0-9]{2,8}$/i)?.[0]?.toLowerCase() ?? "";
  const base = suggestion.replace(/\.[a-z0-9]{2,8}$/i, "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "site-image";
  return `${base}${extension}`;
}

export function validateAnalysis(value: unknown, originalFilename: string): MediaAnalysisResult {
  const obj = asRecord(value);
  if (!obj) throw new Error("Vision model returned incomplete media analysis: response is not an object");
  const altValue = asRecord(obj.alt);
  const alt = Object.fromEntries(Object.entries(altValue ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[1].trim()))
    .map(([locale, text]) => [locale, text.trim().slice(0, 300)]));
  if (!Object.keys(alt).length) throw new Error("Vision model returned empty media analysis: no non-empty alt text");
  // Filename and description are useful but optional; derive safe fallbacks from the
  // visible-description field rather than retrying an otherwise usable answer.
  const firstAlt = Object.values(alt)[0]!;
  const suggestedName = typeof obj.suggestedName === "string" && obj.suggestedName.trim()
    ? obj.suggestedName : originalFilename.replace(/\.[a-z0-9]{2,8}$/i, "") || "site-image";
  const description = typeof obj.description === "string" && obj.description.trim()
    ? obj.description.trim().slice(0, 700) : firstAlt;
  return {
    suggestedName: slugName(suggestedName, originalFilename),
    alt,
    description,
  };
}

export function mediaAnalysisPrompt(language: string): string {
  return `Analyze this site image. Return JSON only: {"suggestedName":"descriptive kebab-case filename without extension","alt":{"${language}":"concise accessible alt text"},"description":"1–2 sentences describing visible contents, orientation, useful placements (hero/gallery/portrait), and notable crop risks"}. Names, alt text, and descriptions must describe only what is visibly present. Do not infer or mention places, people's names, brands, or events unless their text is legible in the image. Do not guess identities or facts not visible.`;
}

function parseAnalysisJson(text: string, finishReason?: string | null): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text.match(/\{[\s\S]*\}/)?.[0];
  if (!candidate) throw new Error(`Vision model returned no JSON (finishReason=${finishReason ?? "unknown"}; contentLength=${text.length})`);
  try {
    return JSON.parse(candidate);
  } catch {
    throw new Error(`Vision model returned malformed JSON (finishReason=${finishReason ?? "unknown"}; contentLength=${text.length})`);
  }
}

export function parseMediaAnalysisResponse(text: string, filename: string, finishReason?: string | null): MediaAnalysisResult {
  try {
    return validateAnalysis(parseAnalysisJson(text, finishReason), filename);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} (finishReason=${finishReason ?? "unknown"})`);
  }
}

function productionDeps(site: SiteRow, token: string, language: string): AnalysisDeps {
  return {
    async media(id) {
      const result = await mcp(site.url, token, "tools/call", { name: "media_get", arguments: { id } });
      const parsed = parseMcpJson(result);
      const obj = asRecord(parsed);
      return (asRecord(obj?.item) ?? obj) as MediaRecord;
    },
    async image(storageKey) {
      const encoded = storageKey.split("/").map(encodeURIComponent).join("/");
      const response = await fetch(`${site.url}/_emdash/api/media/file/${encoded}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Media bytes unavailable (HTTP ${response.status})`);
      const mime = (response.headers.get("content-type") ?? "image/jpeg").split(";")[0]!.trim();
      const declared = Number(response.headers.get("content-length"));
      if (declared > MAX_IMAGE_BYTES) throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} byte analysis limit`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} byte analysis limit`);
      return { mime, bytes };
    },
    async analyze(input) {
      const complete = await llmSession();
      const encoded = btoa(Array.from(input.bytes, (byte) => String.fromCharCode(byte)).join(""));
      const response = await complete<{ content?: string }>({
        max_tokens: 4000,
        messages: [{
          role: "user",
          content: [
            { type: "text", text: mediaAnalysisPrompt(language) },
            { type: "image_url", image_url: { url: `data:${input.mime};base64,${encoded}`, detail: "low" } },
          ],
        }],
      });
      const message = response.message;
      const text = typeof message.content === "string" ? message.content : "";
      return { result: parseMediaAnalysisResponse(text, input.filename, response.finishReason), model: `${response.provider}/${response.model}` };
    },
    async update(id, alt) {
      const result = await mcp(site.url, token, "tools/call", { name: "media_update", arguments: { id, alt } });
      mcpText(result);
    },
  };
}

/**
 * Analyze one media record exactly once after success. A conditional attempts update is the claim:
 * concurrent duplicate deliveries cannot both claim the same attempt.
 */
export async function runMediaAnalysisJob(
  database: D1Database,
  site: SiteRow,
  mediaId: string,
  options: { language?: string; deps?: AnalysisDeps } = {},
): Promise<"done" | "skipped" | "failed" | "capped"> {
  const now = new Date().toISOString();
  await database.prepare(
    `INSERT OR IGNORE INTO media_analysis
       (site_id, media_id, status, attempts, created_at, updated_at)
     VALUES (?1, ?2, 'pending', 0, ?3, ?3)`,
  ).bind(site.id, mediaId, now).run();
  const row = await database.prepare(
    "SELECT status, attempts, updated_at FROM media_analysis WHERE site_id = ?1 AND media_id = ?2",
  ).bind(site.id, mediaId).first<{ status: string; attempts: number; updated_at?: string }>();
  if (!row || row.status === "done") return "skipped";
  if (row.attempts >= MEDIA_ANALYSIS_MAX_ATTEMPTS) return "capped";
  const claim = await database.prepare(
    `UPDATE media_analysis SET status = 'pending', attempts = attempts + 1, error = NULL, updated_at = ?3
     WHERE site_id = ?1 AND media_id = ?2 AND status != 'done' AND attempts = ?4 AND attempts < ?5
       AND (status = 'failed' OR (status = 'pending' AND
         (attempts = 0 OR updated_at < ?6)))`,
  ).bind(site.id, mediaId, now, row.attempts, MEDIA_ANALYSIS_MAX_ATTEMPTS,
    new Date(Date.now() - MEDIA_ANALYSIS_LEASE_MS).toISOString()).run();
  if (!claim.meta.changes) return "skipped";
  const attempt = row.attempts + 1;
  try {
    let deps = options.deps;
    if (!deps) {
      const token = await siteMcpToken(database, site.id);
      if (!token) throw new Error("Site MCP token unavailable");
      deps = productionDeps(site, token, options.language?.trim() || "en");
    }
    const media = await deps.media(mediaId);
    const storageKey = media.storageKey ?? media.meta?.storageKey;
    if (!storageKey) throw new Error("Media record has no storageKey");
    const filename = media.filename || "image.jpg";
    const image = await deps.image(storageKey);
    const { result, model } = await deps.analyze({ ...image, filename, language: options.language?.trim() || "en" });
    const suggestedName = slugName(result.suggestedName, filename);
    // Alt is safe to set only when EmDash still reports it empty. Never overwrite owner text.
    const primaryAlt = result.alt[options.language?.trim() || "en"] ?? Object.values(result.alt)[0]!;
    const currentMedia = await deps.media(mediaId);
    if (!currentMedia.alt?.trim()) await deps.update(mediaId, primaryAlt);
    await database.prepare(
      `UPDATE media_analysis SET status = 'done', model = ?3, suggested_name = ?4, alt_json = ?5,
         description = ?6, analysed_at = ?7, error = NULL, updated_at = ?7
       WHERE site_id = ?1 AND media_id = ?2`,
    ).bind(site.id, mediaId, model, suggestedName, JSON.stringify(result.alt), result.description, new Date().toISOString()).run();
    return "done";
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    await database.prepare(
      `UPDATE media_analysis SET status = 'failed', error = ?3, updated_at = ?4
       WHERE site_id = ?1 AND media_id = ?2 AND status != 'done'`,
    ).bind(site.id, mediaId, detail, new Date().toISOString()).run();
    console.error(`[media-analysis] ${site.id}/${mediaId} attempt ${attempt} failed`, detail);
    return "failed";
  }
}
