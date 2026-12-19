/**
 * Answer the front's development content contract for one platform site.
 *
 * The tenant container's dev server renders the site's own front source against the site's own
 * EmDash content. The container holds no CMS token, so the dashboard reads the published content
 * with the site's stored webmaster token and answers `content-v1` calls from it. The answer is
 * built with the same reader and body assembly as a frozen review (`buildReviewContent`), so the
 * preview draws exactly the published site content: no draft, no held edit, no write.
 */
import type { D1Database } from "./d1";
import { buildReviewContent, type ReviewContentBody } from "./review-content";
import type { SiteRow } from "./sites";

export class SiteContentError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "SiteContentError";
  }
}

const fail = (status: number, code: string): never => {
  throw new SiteContentError(status, code);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, max = 200): string =>
  typeof value === "string" && value.trim() && value.length <= max ? value.trim() : "";

export type SiteContentCall = { fn: string; args?: Record<string, unknown> };

/** Validate the wire call: only the three content-v1 functions, with bounded arguments. */
export function readSiteContentCall(raw: unknown): SiteContentCall {
  if (!isRecord(raw)) return fail(400, "invalid_request");
  const fn = text(raw.fn, 40);
  if (!fn) return fail(400, "invalid_call");
  if (raw.args !== undefined && !isRecord(raw.args)) return fail(400, "invalid_args");
  const args = isRecord(raw.args) ? raw.args : {};
  if (fn === "site") {
    const menus = args.menus;
    if (menus !== undefined && menus !== "all") {
      if (!Array.isArray(menus) || menus.length > 100 || menus.some((name) => !text(name, 200))) {
        return fail(400, "invalid_args");
      }
    }
  } else if (fn === "entry") {
    if (!text(args.collection, 120) || !text(args.slug, 500)) return fail(400, "invalid_args");
  } else if (fn === "entries") {
    if (!text(args.collection, 120)) return fail(400, "invalid_args");
    if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 500)) {
      return fail(400, "invalid_args");
    }
    if (args.order !== undefined && args.order !== "asc" && args.order !== "desc") return fail(400, "invalid_args");
    if (args.orderBy !== undefined) {
      if (!isRecord(args.orderBy) || (args.orderBy.published_at !== undefined && args.orderBy.published_at !== "asc" && args.orderBy.published_at !== "desc")) {
        return fail(400, "invalid_args");
      }
    }
  } else {
    return fail(400, "unknown_function");
  }
  return { fn, args };
}

/** Answer one content-v1 call from the site's published content body. */
export function contentAnswer(body: ReviewContentBody, call: SiteContentCall): Record<string, unknown> {
  const args = call.args ?? {};
  if (call.fn === "site") {
    const wanted = args.menus ?? [];
    const names = wanted === "all" ? Object.keys(body.menus) : (wanted as string[]);
    return {
      settings: body.settings,
      menus: Object.fromEntries(names.map((name) => [name, body.menus[name] ?? null])),
    };
  }
  if (call.fn === "entry") {
    const collection = String(args.collection);
    const slug = String(args.slug);
    const entries = body.entries[collection] ?? [];
    const found = entries.find((entry) => entry?.data?.slug === slug) ?? null;
    return { entry: found ? { id: found.id, data: found.data } : null };
  }
  const collection = String(args.collection);
  const list = [...(body.entries[collection] ?? [])];
  const orderBy = isRecord(args.orderBy) ? args.orderBy.published_at : undefined;
  const order = args.order ?? orderBy ?? "desc";
  list.sort(
    (a, b) =>
      String(a?.data?.published_at ?? "").localeCompare(String(b?.data?.published_at ?? "")) *
      (order === "asc" ? 1 : -1),
  );
  const limit = typeof args.limit === "number" ? args.limit : list.length;
  return { entries: list.slice(0, limit).map((entry) => ({ id: entry.id, data: entry.data })) };
}

/**
 * Read one site's published content and answer the call.
 *
 * Refuses anything but a platform-hosted site with its repository mapped: the content route is
 * for a workspace editing that site's front, and the repository in the request is checked against
 * the site row by the route before this is called.
 */
export async function answerSiteContent(
  database: D1Database,
  site: SiteRow,
  raw: unknown,
): Promise<Record<string, unknown>> {
  if (!site.code_repo) return fail(404, "unknown_site");
  const call = readSiteContentCall(raw);
  let content;
  try {
    content = await buildReviewContent(database, site);
  } catch (error) {
    console.error("[site-content]", error instanceof Error ? error.message : "failed");
    return fail(502, "site_content_unavailable");
  }
  return contentAnswer(content.body, call);
}
