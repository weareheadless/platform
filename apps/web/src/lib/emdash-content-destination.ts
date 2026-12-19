/**
 * The EmDash destination for platform-hosted sites: an Editorial article becomes a draft post in
 * the site's own EmDash `posts` collection.
 *
 * This is the adapter behind `content-destinations.ts` for sites whose hosting is `platform`. It
 * is chosen by the site row's hosting, never by a tenant flag. The write uses the site's own
 * bearer MCP token (`siteMcpToken`) against that one site's `/_emdash/api/mcp` endpoint:
 *
 * - `content_create` always creates with `status: "draft"` (or `content_update` on an existing
 *   draft); this adapter never calls `content_publish`. Publishing stays the owner's press in
 *   EmDash;
 * - title, body (Markdown, converted to Portable Text by EmDash), excerpt, the SEO pair and the
 *   locale are written on the post;
 * - a featured image is downloaded, uploaded through `media_upload` into the site's own media
 *   library, and attached to the post's `cover` field as the local media value;
 * - one entry is written per requested locale, linked with `translationOf`, and the primary
 *   entry's id is the job's recorded destination entry id;
 * - the write is idempotent per operation: the slug carries a digest of the operation key, and an
 *   existing entry under that slug is returned instead of creating a second post after a retry.
 *
 * A site that is not reachable, a missing token, a non-`article` kind or a `publish` action is a
 * coded refusal, never a guess or a second write path.
 */
import { destinationAuthorised, type ContentKind, type DestinationAdapter, type DestinationArtifact, type DestinationCapabilities, type DestinationImage, type DestinationLocaleOutput, type DestinationReadResult, type DestinationResolve, type DestinationSchema, type DestinationTarget, type DestinationWriteInput, type DestinationWriteResult } from "./content-destinations";
import { first } from "./db";
import type { D1Database } from "./d1";
import { siteHosting } from "./publish-grants";
import { siteMcpToken } from "./sites";

/** The externally issued mapping this adapter was authorised against. */
export type EmdashDestinationMapping = {
  /** The platform site row this adapter may write to. */
  siteId: string;
  /** The site's own platform origin, where `/_emdash/api/mcp` lives. */
  url: string;
  /** The site's public domain, used only to report an entry URL. */
  domain: string | null;
};

export type EmdashContentDestinationOptions = {
  mapping: EmdashDestinationMapping;
  /** The site's bearer MCP token, or a provider that reads it lazily. */
  token: string | (() => Promise<string | null>) | null;
  /** A test seam for the same MCP endpoint; production leaves it unset. */
  baseUrl?: string;
  /** A test seam for fetching the featured image; production uses global fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

class EmdashToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EmdashToolError";
    this.code = code;
  }
}

class EmdashTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmdashTransportError";
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;
const IMAGE_TIMEOUT_MS = 20_000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/avif": ".avif",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function truncate(value: string, max = 300): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function collectionOf(target: DestinationTarget): string {
  return textOf(target.collection) || "posts";
}

function normalizeLocale(locale: string | undefined): string {
  const cleaned = textOf(locale) || "en";
  return cleaned.slice(0, 40);
}

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

async function digestHex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The deterministic slug of one operation/locale pair: a retry finds its own entry. */
async function slugFor(base: string, operationKey: string): Promise<string> {
  const readable = slugify(base) || "article";
  const digest = await digestHex(`emdash|${operationKey}`);
  return `${readable}-${digest.slice(0, 10)}`;
}

function errorText(error: unknown): string {
  return truncate(error instanceof Error ? error.message : String(error));
}

function refused(error: unknown): DestinationWriteResult {
  if (error instanceof EmdashToolError) {
    const code = error.code.toUpperCase();
    if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "INSUFFICIENT_PERMISSIONS" || code === "AUTH_ERROR") {
      return { state: "unsupported", code: "destination_auth", detail: truncate(error.message) };
    }
    if (code === "NOT_FOUND" || code === "COLLECTION_NOT_FOUND" || code === "NOT_CONFIGURED") {
      return { state: "unsupported", code: "destination_setup_required", detail: truncate(error.message) };
    }
    if (code === "VALIDATION_ERROR" || code === "SCHEMA_ERROR" || code === "SLUG_CONFLICT" || code === "CONFLICT") {
      return { state: "unsupported", code: "destination_write_refused", detail: truncate(error.message) };
    }
    return { state: "unsupported", code: "destination_write_refused", detail: truncate(error.message) };
  }
  return { state: "unknown", code: "destination_write_unknown", detail: errorText(error) };
}

function isMissingTool(error: unknown): boolean {
  return error instanceof EmdashToolError && ["NOT_FOUND", "COLLECTION_NOT_FOUND"].includes(error.code.toUpperCase());
}

function isAuthTool(error: unknown): boolean {
  return (
    error instanceof EmdashToolError &&
    ["UNAUTHORIZED", "FORBIDDEN", "INSUFFICIENT_PERMISSIONS", "AUTH_ERROR"].includes(error.code.toUpperCase())
  );
}

/**
 * The first text block of an MCP tool result. The site's MCP answers JSON in `content[].text`;
 * an error carries `[CODE] message` and `_meta.code`.
 */
function parseMcpResponse(raw: string): unknown {
  const lines = raw.split("\n");
  const dataLine = lines.find((line) => line.trim().startsWith("data:"));
  const payload = dataLine ? dataLine.trim().slice(5).trim() : raw.trim();
  if (!payload) throw new EmdashTransportError("the site answered with an empty body");
  let message: unknown;
  try {
    message = JSON.parse(payload);
  } catch {
    throw new EmdashTransportError("the site's MCP answer was not JSON");
  }
  if (!isRecord(message)) throw new EmdashTransportError("the site's MCP answer was not an object");
  if (isRecord(message.error)) {
    const text = message.error.message;
    throw new EmdashToolError("MCP_ERROR", typeof text === "string" ? text : "the site refused the MCP call");
  }
  const result = isRecord(message.result) ? message.result : {};
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .filter((part): part is Record<string, unknown> => isRecord(part) && part.type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
  if (result.isError) {
    const meta = isRecord(result._meta) ? result._meta : {};
    const codeFromMeta = typeof meta.code === "string" ? meta.code : "";
    const codeFromText = /^\[([A-Z0-9_]+)\]/.exec(text)?.[1] ?? "";
    throw new EmdashToolError(codeFromMeta || codeFromText || "TOOL_ERROR", truncate(text.replace(/^\[[^\]]+\]\s*/, "")));
  }
  if (!text) return result.structuredContent ?? null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** One MCP tool call against this site's own endpoint. */
async function callTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/_emdash/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    throw new EmdashTransportError(errorText(error) || "the site could not be reached");
  }
  const raw = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    throw new EmdashToolError("UNAUTHORIZED", `the site refused the MCP credential (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new EmdashTransportError(`the site returned HTTP ${response.status}`);
  }
  return parseMcpResponse(raw);
}

function schemaFrom(collection: string, raw: unknown): DestinationSchema | undefined {
  if (!isRecord(raw)) return undefined;
  const source = isRecord(raw.collection) ? raw.collection : raw;
  const fields = Array.isArray(source.fields) ? source.fields : Array.isArray(raw.fields) ? raw.fields : [];
  if (!fields.length) return undefined;
  const slots = fields.flatMap((field) => {
    if (!isRecord(field)) return [];
    const slot = textOf(field.slug) || textOf(field.name);
    if (!slot) return [];
    return [
      {
        slot,
        type: (textOf(field.type) || "text").toUpperCase(),
        required: field.required === true || field.required === 1,
        readOnly: field.readOnly === true || field.readonly === true,
      },
    ];
  });
  if (!slots.length) return undefined;
  const revision = textOf(source.updatedAt) || textOf(source.updated_at) || (source.revision != null ? String(source.revision) : "");
  return { schemaId: collection, schemaRevision: revision || null, slots };
}

/** The media value an EmDash `image` field stores, built from `media_upload`'s returned item. */
export function mediaValueOf(item: Record<string, unknown>, fallback: { alt?: string; contentType: string; filename: string }): Record<string, unknown> {
  const alt = textOf(item.alt) || fallback.alt || fallback.filename;
  const width = typeof item.width === "number" ? item.width : undefined;
  const height = typeof item.height === "number" ? item.height : undefined;
  return {
    provider: "local",
    id: String(item.id ?? ""),
    alt,
    mimeType: textOf(item.mimeType) || fallback.contentType,
    filename: textOf(item.filename) || fallback.filename,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    meta: { storageKey: textOf(item.storageKey) },
  };
}

function itemOf(result: unknown): Record<string, unknown> | null {
  if (!isRecord(result)) return null;
  if (isRecord(result.item)) return result.item;
  if (isRecord(result.data) && isRecord(result.data.item)) return result.data.item;
  return null;
}

function revisionFrom(result: unknown, item: Record<string, unknown> | null): string | null {
  if (isRecord(result)) {
    const rev = textOf(result._rev) || textOf(result.rev);
    if (rev) return rev;
    if (item) {
      const fallback = textOf(item.updatedAt) || textOf(item.updated_at) || textOf(item._rev);
      if (fallback) return fallback;
    }
  }
  return null;
}

class EmdashContentDestination implements DestinationAdapter {
  readonly name = "emdash";
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private tokenPromise: Promise<string | null> | null = null;

  constructor(private readonly options: EmdashContentDestinationOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.baseUrl = options.baseUrl ?? options.mapping.url;
  }

  private async token(): Promise<string | null> {
    if (!this.tokenPromise) {
      const source = this.options.token;
      this.tokenPromise = Promise.resolve(
        typeof source === "function" ? source() : source,
      ).catch(() => null);
    }
    return this.tokenPromise;
  }

  private async tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const token = await this.token();
    if (!token) throw new EmdashToolError("NOT_CONFIGURED", "This site has no EmDash token.");
    return callTool(this.baseUrl, token, name, args, this.fetchImpl, this.timeoutMs);
  }

  capabilities(): DestinationCapabilities {
    return {
      draft: true,
      update: true,
      // A platform-site destination never publishes: publishing is the owner's press in EmDash.
      publish: false,
      readback: true,
      revalidate: false,
      rollback: false,
    };
  }

  async resolve(target: DestinationTarget, kind: ContentKind): Promise<DestinationResolve> {
    if (kind !== "article") {
      return {
        state: "schema_unsupported",
        code: "destination_kind_unsupported",
        detail: `An EmDash platform destination delivers article drafts; it cannot hold ${kind}.`,
      };
    }
    if (!(await this.token())) {
      return { state: "setup_required", code: "destination_setup_required", detail: "This site's EmDash token is not available." };
    }
    const collection = collectionOf(target);
    let schema: DestinationSchema | undefined;
    try {
      schema = schemaFrom(collection, await this.tool("schema_get_collection", { slug: collection }));
    } catch (error) {
      if (isMissingTool(error)) {
        return { state: "setup_required", code: "destination_setup_required", detail: `The site has no ${collection} collection.` };
      }
      if (isAuthTool(error)) {
        return { state: "setup_required", code: "destination_auth", detail: "EmDash did not accept the site's token." };
      }
      return { state: "setup_required", code: "destination_unavailable", detail: errorText(error) || "EmDash did not answer." };
    }
    if (!schema) {
      return { state: "setup_required", code: "destination_setup_required", detail: `The site's ${collection} collection has no readable fields.` };
    }

    let entry: { id: string; revision: string | null } | null = null;
    if (target.entryId) {
      try {
        const found = await this.tool("content_get", { collection, id: target.entryId, markdown: true });
        const item = itemOf(found);
        if (!item || !textOf(item.id)) {
          return { state: "setup_required", code: "destination_entry_missing", detail: `Entry ${target.entryId} does not exist in ${collection}.` };
        }
        entry = { id: textOf(item.id), revision: revisionFrom(found, item) };
      } catch (error) {
        if (isMissingTool(error)) {
          return { state: "setup_required", code: "destination_entry_missing", detail: `Entry ${target.entryId} does not exist in ${collection}.` };
        }
        if (isAuthTool(error)) {
          return { state: "setup_required", code: "destination_auth", detail: "EmDash did not accept the site's token." };
        }
        return { state: "setup_required", code: "destination_unavailable", detail: errorText(error) || "EmDash did not answer." };
      }
    }

    return { state: "ready", capabilities: this.capabilities(), schema, entry };
  }

  /** Read an existing entry by deterministic slug, or null when it does not exist yet. */
  private async findBySlug(collection: string, slug: string, locale: string): Promise<{ item: Record<string, unknown>; revision: string | null } | null> {
    try {
      const found = await this.tool("content_get", { collection, id: slug, locale, markdown: true });
      const item = itemOf(found);
      if (!item || !textOf(item.id)) return null;
      return { item, revision: revisionFrom(found, item) };
    } catch (error) {
      if (isMissingTool(error)) return null;
      throw error;
    }
  }

  private async uploadCover(image: DestinationImage): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(image.url, {
        method: "GET",
        headers: { accept: "image/jpeg, image/png, image/webp, image/avif, image/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new EmdashToolError("MEDIA_FAILED", `the featured image could not be downloaded: ${errorText(error)}`);
    }
    if (!response.ok) {
      throw new EmdashToolError("MEDIA_FAILED", `the featured image could not be downloaded (HTTP ${response.status})`);
    }
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const extension = IMAGE_TYPES[contentType];
    if (!extension) {
      throw new EmdashToolError("MEDIA_FAILED", `the featured image is ${contentType || "an unknown type"}, which the media library does not accept`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new EmdashToolError("MEDIA_FAILED", "the featured image was empty");
    if (bytes.length > MAX_IMAGE_BYTES) throw new EmdashToolError("MEDIA_FAILED", "the featured image is larger than 6 MB");
    let pathName = "cover";
    try {
      const path = new URL(image.url).pathname;
      const base = path.split("/").filter(Boolean).pop() ?? "cover";
      pathName = base.replace(/\.[a-z0-9]+$/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80) || "cover";
    } catch {
      /* the URL was already validated as safe http(s) */
    }
    const filename = `${pathName}${extension}`;
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    const uploaded = await this.tool("media_upload", {
      filename,
      base64: btoa(binary),
      contentType,
      ...(image.alt ? { alt: image.alt.slice(0, 300) } : {}),
      ...(image.credit ? { caption: image.credit.slice(0, 500) } : {}),
    });
    const item = itemOf(uploaded);
    if (!item || !textOf(item.id)) {
      throw new EmdashToolError("MEDIA_FAILED", "the media upload returned no media item");
    }
    return mediaValueOf(item, { alt: image.alt, contentType, filename });
  }

  private async seoOf(output: DestinationLocaleOutput, fallback: DestinationArtifact): Promise<Record<string, string> | null> {
    const source = output.seo ?? fallback.seo;
    const title = textOf(source?.title) || textOf(output.title) || textOf(fallback.title);
    const description = textOf(source?.description) || textOf(output.excerpt) || textOf(fallback.excerpt);
    const seo: Record<string, string> = {};
    if (title) seo.title = title.slice(0, 200);
    if (description) seo.description = description.slice(0, 500);
    return Object.keys(seo).length ? seo : null;
  }

  private outputsOf(artifact: DestinationArtifact): DestinationLocaleOutput[] {
    if (Array.isArray(artifact.locales) && artifact.locales.length) return artifact.locales;
    return [{ locale: artifact.locale || "en", title: artifact.title, body: artifact.body }];
  }

  async write(input: DestinationWriteInput): Promise<DestinationWriteResult> {
    if (input.kind !== "article") {
      return { state: "unsupported", code: "destination_kind_unsupported", detail: `An EmDash platform destination cannot hold ${input.kind}.` };
    }
    if (input.action !== "draft") {
      return {
        state: "unsupported",
        code: "destination_publish_unsupported",
        detail: "EmDash platform sites receive drafts; the owner publishes them in EmDash.",
      };
    }
    if (!(await this.token())) {
      return { state: "unsupported", code: "destination_setup_required", detail: "This site's EmDash token is not available." };
    }
    const collection = collectionOf(input.target);
    const outputs = this.outputsOf(input.artifact);

    // Update an explicit entry (a refresh), with the base revision checked first.
    if (input.target.entryId) {
      return this.updateExisting(collection, input);
    }

    let primaryId: string | null = null;
    let primaryRevision: string | null = null;
    let primaryLive = false;
    const mediaCache = new Map<string, Record<string, unknown>>();

    for (let index = 0; index < outputs.length; index += 1) {
      const output = outputs[index]!;
      const locale = normalizeLocale(output.locale);
      const title = textOf(output.title) || textOf(input.artifact.title);
      if (!title) {
        return { state: "unsupported", code: "destination_required_slot_missing", detail: "The article has no title, which a post requires." };
      }
      const body = typeof output.body === "string" ? output.body : input.artifact.body;
      const excerpt = textOf(output.excerpt) || textOf(input.artifact.excerpt);
      const slug = await slugFor(textOf(output.slug) || textOf(input.artifact.slug) || title, input.operationKey);

      try {
        const existing = await this.findBySlug(collection, slug, locale);
        if (existing) {
          const id = textOf(existing.item.id);
          if (index === 0) {
            primaryId = id;
            primaryRevision = existing.revision;
            primaryLive = textOf(existing.item.status) === "published";
          }
          continue;
        }

        const image = output.image ?? input.artifact.image;
        let cover: Record<string, unknown> | null = null;
        if (image?.url) {
          cover = mediaCache.get(image.url) ?? null;
          if (!cover) {
            cover = await this.uploadCover(image);
            mediaCache.set(image.url, cover);
          }
        }

        const data: Record<string, unknown> = {
          title,
          ...(body ? { body } : {}),
          ...(excerpt ? { excerpt } : {}),
          ...(cover ? { cover } : {}),
        };
        const seo = await this.seoOf(output, input.artifact);
        const args: Record<string, unknown> = {
          collection,
          data,
          slug,
          status: "draft",
          locale,
          ...(index > 0 && primaryId ? { translationOf: primaryId } : {}),
          ...(seo ? { seo } : {}),
        };
        let created: unknown;
        try {
          created = await this.tool("content_create", args);
        } catch (error) {
          // A concurrent/duplicate create can lose the slug race; the existing entry is this
          // operation's entry, so read it back rather than writing a second post.
          if (error instanceof EmdashToolError && ["SLUG_CONFLICT", "CONFLICT"].includes(error.code.toUpperCase())) {
            const raced = await this.findBySlug(collection, slug, locale);
            if (raced) {
              if (index === 0) {
                primaryId = textOf(raced.item.id);
                primaryRevision = raced.revision;
                primaryLive = textOf(raced.item.status) === "published";
              }
              continue;
            }
          }
          throw error;
        }
        const item = itemOf(created);
        const id = item ? textOf(item.id) : "";
        if (!id) return { state: "unknown", code: "destination_write_unknown", detail: "The site answered without an entry id." };
        if (index === 0) {
          primaryId = id;
          primaryRevision = revisionFrom(created, item);
          primaryLive = textOf(item?.status) === "published";
        }
      } catch (error) {
        return refused(error);
      }
    }

    if (!primaryId) return { state: "unknown", code: "destination_write_unknown", detail: "The site returned no entry id." };
    return { state: "written", entryId: primaryId, revision: primaryRevision, live: primaryLive };
  }

  private async updateExisting(collection: string, input: DestinationWriteInput): Promise<DestinationWriteResult> {
    const entryId = input.target.entryId!;
    try {
      const currentRaw = await this.tool("content_get", { collection, id: entryId, markdown: true });
      const current = itemOf(currentRaw);
      if (!current || !textOf(current.id)) {
        return { state: "unsupported", code: "destination_entry_missing", detail: `Entry ${entryId} no longer exists in ${collection}.` };
      }
      const currentRevision = revisionFrom(currentRaw, current);
      if (input.expectedBaseRevision !== null && input.expectedBaseRevision !== currentRevision) {
        return {
          state: "conflict",
          code: "destination_revision_conflict",
          detail: `Expected revision ${input.expectedBaseRevision}, found ${currentRevision ?? "none"}.`,
        };
      }
      const output = this.outputsOf(input.artifact)[0]!;
      const title = textOf(output.title) || textOf(input.artifact.title);
      if (!title) return { state: "unsupported", code: "destination_required_slot_missing", detail: "The article has no title, which a post requires." };
      const body = typeof output.body === "string" ? output.body : input.artifact.body;
      const excerpt = textOf(output.excerpt) || textOf(input.artifact.excerpt);
      const image = output.image ?? input.artifact.image;
      const cover = image?.url ? await this.uploadCover(image) : null;
      const data: Record<string, unknown> = {
        title,
        ...(body ? { body } : {}),
        ...(excerpt ? { excerpt } : {}),
        ...(cover ? { cover } : {}),
      };
      const seo = await this.seoOf(output, input.artifact);
      const updated = await this.tool("content_update", {
        collection,
        id: entryId,
        _rev: currentRevision,
        data,
        ...(seo ? { seo } : {}),
      });
      const item = itemOf(updated) ?? current;
      return {
        state: "written",
        entryId: textOf(item.id) || entryId,
        revision: revisionFrom(updated, item),
        live: false,
      };
    } catch (error) {
      if (isMissingTool(error)) {
        return { state: "unsupported", code: "destination_entry_missing", detail: `Entry ${entryId} no longer exists in ${collection}.` };
      }
      return refused(error);
    }
  }

  async read(input: { target: DestinationTarget; entryId: string }): Promise<DestinationReadResult> {
    if (!(await this.token())) return { state: "failed", code: "destination_not_mapped", detail: "This site's EmDash token is not available." };
    const collection = collectionOf(input.target);
    let raw: unknown;
    try {
      raw = await this.tool("content_get", { collection, id: input.entryId, markdown: true });
    } catch (error) {
      if (isMissingTool(error)) return { state: "missing", code: "entry_missing" };
      if (isAuthTool(error)) return { state: "failed", code: "destination_auth", detail: "EmDash did not accept the site's token." };
      return { state: "failed", code: "destination_read_failed", detail: errorText(error) || "EmDash did not answer." };
    }
    const item = itemOf(raw);
    if (!item) return { state: "missing", code: "entry_missing" };
    const id = textOf(item.id) || input.entryId;
    const data = isRecord(item.data) ? item.data : item;
    const seo = isRecord(item.seo) ? item.seo : {};
    const status = textOf(item.status) || "draft";
    const slug = textOf(item.slug) || textOf(data.slug);
    const fields: Record<string, string> = {};
    const title = textOf(data.title) || textOf(item.title);
    if (title) fields.title = title;
    if (data.body !== undefined && data.body !== null) {
      fields.body = typeof data.body === "string" ? data.body : JSON.stringify(data.body);
    }
    if (data.excerpt !== undefined && data.excerpt !== null) fields.excerpt = String(data.excerpt);
    if (data.cover !== undefined && data.cover !== null) fields.cover = JSON.stringify(data.cover);
    if (textOf(seo.title)) fields.seo_title = textOf(seo.title);
    if (textOf(seo.description)) fields.seo_description = textOf(seo.description);
    if (textOf(item.locale)) fields.locale = textOf(item.locale);
    if (slug) fields.slug = slug;
    fields.status = status;
    let url: string | null = null;
    const origin = textOf(this.options.mapping.domain) || textOf(this.options.mapping.url);
    if (origin && slug) {
      const withScheme = /^https?:\/\//i.test(origin) ? origin.replace(/\/$/, "") : `https://${origin.replace(/\/$/, "")}`;
      url = `${withScheme}/blog/${slug}`;
    }
    return {
      state: "ok",
      entryId: id,
      revision: revisionFrom(raw, item),
      live: status === "published",
      url,
      fields,
    };
  }
}

/** Build the adapter for one authorised platform-site mapping. */
export function emdashContentDestination(options: EmdashContentDestinationOptions): DestinationAdapter {
  return new EmdashContentDestination(options);
}

type SiteRow = { id: string; provider: string; hosting: string | null; url: string; domain: string | null };

/**
 * The production EmDash registry: the reference must belong to this account and name a site
 * whose hosting is `platform`. A Wix or worker-hosted site is not an EmDash destination.
 */
export async function emdashDestinationFor(database: D1Database, customerId: string, target: DestinationTarget): Promise<DestinationAdapter | null> {
  if (!customerId || !target.reference) return null;
  if (!(await destinationAuthorised(database, customerId, target.reference))) return null;
  const site = await first<SiteRow>(
    database
      .prepare("SELECT id, provider, hosting, url, domain FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1")
      .bind(customerId, target.reference),
  );
  if (!site || siteHosting({ provider: site.provider, hosting: site.hosting }) !== "platform") return null;
  return emdashContentDestination({
    mapping: {
      siteId: site.id,
      url: textOf(site.url),
      domain: textOf(site.domain) || null,
    },
    token: () => siteMcpToken(database, site.id),
  });
}
