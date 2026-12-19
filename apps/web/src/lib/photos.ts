/**
 * Photos for the webmaster, from Unsplash, following its API guidelines
 * (help.unsplash.com/en/articles/2511245): a used photo is shown from the address the API
 * returned (hotlinked, never copied), its download_location is pinged when it is chosen, and
 * the site credits the photographer and Unsplash with links (the template's
 * PhotoCredit, from the value's meta).
 *
 * The catalogue (migration 0019) is shared by every tenant: a search is stored, so a repeated
 * query is answered from `photo_queries` (fresh for 30 days) and its photos come from
 * `photo_catalog`; when the API is rate-limited, a plain word-overlap match over the catalogue's
 * descriptions and tags answers instead. Only the address Unsplash returned is stored.
 */
import type { D1Database } from "./d1";
import { setting } from "./env";

type UnsplashPhoto = {
  id: string;
  width: number;
  height: number;
  color: string | null;
  description: string | null;
  alt_description: string | null;
  blur_hash?: string | null;
  tags?: { title?: string }[];
  urls: { raw: string };
  links: { download_location: string; html: string };
  user: { name: string; username?: string; links: { html: string } };
};

const API = "https://api.unsplash.com";
const UTM = "utm_source=weareheadless&utm_medium=referral";

/** How long a stored search is reused before it is fetched from Unsplash again. */
export const PHOTO_QUERY_TTL_DAYS = 30;
/** How many download notifications one flush sends: the pacing Unsplash asks for. */
export const PHOTO_DOWNLOADS_PER_RUN = 20;
/** The most catalogue rows a word-overlap fallback reads and scores (a relevance window). */
const CATALOG_MATCH_LIMIT = 200;

export const PHOTO_TOOLS = [
  {
    type: "function",
    function: {
      name: "photo_search",
      description:
        "Search free stock photos (Unsplash). Returns up to 8 photos with their ids, and shows you each photo as a small image right after, so you can look at them and choose. Use English keywords that describe what should be in the photo (e.g. 'sourdough bread on wooden table').",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          orientation: { type: "string", enum: ["landscape", "portrait", "squarish"], description: "Default landscape" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "photo_use",
      description:
        "Choose a photo found with photo_search. Returns the value to put in an image field (for example a section's \"image\"), and for a custom section an image address and the credit HTML to place next to it. Give alt text in the site's language describing the photo.",
      parameters: {
        type: "object",
        properties: { photo_id: { type: "string" }, alt: { type: "string" } },
        required: ["photo_id", "alt"],
      },
    },
  },
] as const;

export const PHOTO_TOOL_NAMES = new Set<string>(PHOTO_TOOLS.map((tool) => tool.function.name));

class PhotosUnavailable extends Error {}

/**
 * No call to the photo library may outlast this. A library that stops answering must fail the
 * call — and be reported as unavailable — rather than hold a turn for its whole budget: a first
 * build has twelve minutes, and one unanswered search was enough to spend them all.
 */
const PHOTO_CALL_MS = 15_000;
const photoTimeout = () => AbortSignal.timeout(PHOTO_CALL_MS);

const UNAVAILABLE =
  "Error: photos are unavailable right now (the photo library's hourly limit is reached). Don't search again in this turn: keep the images that are there and finish the text.";

async function unsplash<T>(key: string, path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { headers: { authorization: `Client-ID ${key}`, "accept-version": "v1" }, signal: photoTimeout() });
  const text = response.ok ? "" : await response.text();
  if (response.status === 429 || (response.status === 403 && /rate limit/i.test(text))) throw new PhotosUnavailable(text.slice(0, 200));
  if (!response.ok) throw new Error(`Unsplash ${response.status}: ${text.slice(0, 200)}`);
  return (await response.json()) as T;
}

export type PhotoResult = { text: string; images?: { label: string; dataUrl: string }[] };

// --- The catalogue ---------------------------------------------------------------------------

/** A photo as the tools use it, from Unsplash or from the catalogue row it was stored as. */
type PhotoRef = {
  id: string;
  raw: string;
  width: number;
  height: number;
  color: string | null;
  blurHash: string | null;
  description: string;
  alt: string;
  tags: string[];
  photographer: string;
  photographerUrl: string | null;
  photoUrl: string | null;
  downloadLocation: string | null;
};

type CatalogRow = {
  id: string;
  raw: string;
  width: number | null;
  height: number | null;
  color: string | null;
  blur_hash: string | null;
  description: string | null;
  alt: string | null;
  tags: string | null;
  photographer: string | null;
  photographer_username: string | null;
  photographer_url: string | null;
  download_location: string | null;
};

const iso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** The one normalization that is a fact in every language: case, accents and whitespace. */
export function normalizePhotoQuery(query: string): string {
  return query
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a stored query is still fresh: the API is asked again only after the TTL. */
export function queryIsFresh(fetchedAt: string, now: number = Date.now()): boolean {
  const at = Date.parse(fetchedAt);
  return Number.isFinite(at) && now - at < PHOTO_QUERY_TTL_DAYS * 86_400_000;
}

function fromUnsplash(photo: UnsplashPhoto): PhotoRef {
  return {
    id: photo.id,
    raw: photo.urls.raw,
    width: photo.width,
    height: photo.height,
    color: photo.color,
    blurHash: photo.blur_hash ?? null,
    description: photo.alt_description ?? photo.description ?? "",
    alt: photo.alt_description ?? photo.description ?? "",
    tags: (photo.tags ?? []).map((tag) => String(tag.title ?? "")).filter(Boolean),
    photographer: photo.user.name,
    photographerUrl: photo.user.links.html,
    photoUrl: photo.links.html,
    downloadLocation: photo.links.download_location,
  };
}

function fromRow(row: CatalogRow): PhotoRef {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags ?? "[]") as unknown;
    if (Array.isArray(parsed)) tags = parsed.map(String);
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    raw: row.raw,
    width: row.width ?? 0,
    height: row.height ?? 0,
    color: row.color,
    blurHash: row.blur_hash,
    description: row.description ?? row.alt ?? "",
    alt: row.alt ?? row.description ?? "",
    tags,
    photographer: row.photographer ?? "",
    photographerUrl: row.photographer_url,
    photoUrl: null,
    downloadLocation: row.download_location,
  };
}

async function rows<T>(database: D1Database, sql: string, ...binds: (string | number | null)[]): Promise<T[]> {
  const result = await database.prepare(sql).bind(...binds).all<T>();
  return result.results;
}

async function row<T>(database: D1Database, sql: string, ...binds: (string | number | null)[]): Promise<T | null> {
  return database.prepare(sql).bind(...binds).first<T>();
}

const CATALOG_COLUMNS =
  "id, raw, width, height, color, blur_hash, description, alt, tags, photographer, photographer_username, photographer_url, download_location";

/** Store every photo a search returned, so its id resolves without a second lookup. */
export async function savePhotos(database: D1Database, photos: PhotoRef[]): Promise<void> {
  if (!photos.length) return;
  const statement = database.prepare(
    `INSERT INTO photo_catalog (${CATALOG_COLUMNS}, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
     ON CONFLICT (id) DO UPDATE SET
       raw = excluded.raw, width = excluded.width, height = excluded.height, color = excluded.color,
       blur_hash = excluded.blur_hash, description = excluded.description, alt = excluded.alt, tags = excluded.tags,
       photographer = excluded.photographer, photographer_username = excluded.photographer_username,
       photographer_url = excluded.photographer_url, download_location = excluded.download_location`,
  );
  const now = iso();
  await database.batch(
    photos.map((photo) =>
      statement.bind(
        photo.id,
        photo.raw,
        photo.width || null,
        photo.height || null,
        photo.color,
        photo.blurHash,
        photo.description || null,
        photo.alt || null,
        JSON.stringify(photo.tags),
        photo.photographer || null,
        null,
        photo.photographerUrl,
        photo.downloadLocation,
        now,
      ),
    ),
  );
}

/** Store one search's result, in order, so the same query is answered without the API. */
export async function saveQuery(database: D1Database, query: string, orientation: string, photoIds: string[]): Promise<void> {
  await database
    .prepare(
      `INSERT INTO photo_queries (query, orientation, photo_ids, fetched_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (query, orientation) DO UPDATE SET photo_ids = excluded.photo_ids, fetched_at = excluded.fetched_at`,
    )
    .bind(normalizePhotoQuery(query), orientation, JSON.stringify(photoIds), iso())
    .run();
}

/** The stored result of a search, or null when it is missing or older than the TTL. */
export async function readQuery(database: D1Database, query: string, orientation: string): Promise<string[] | null> {
  const stored = await row<{ photo_ids: string; fetched_at: string }>(
    database,
    "SELECT photo_ids, fetched_at FROM photo_queries WHERE query = ?1 AND orientation = ?2",
    normalizePhotoQuery(query),
    orientation,
  );
  if (!stored || !queryIsFresh(stored.fetched_at)) return null;
  try {
    const ids = JSON.parse(stored.photo_ids) as unknown;
    return Array.isArray(ids) ? ids.map(String) : null;
  } catch {
    return null;
  }
}

async function loadPhotos(database: D1Database, ids: string[]): Promise<PhotoRef[]> {
  if (!ids.length) return [];
  const placeholders = ids.map((_, index) => `?${index + 1}`).join(", ");
  const found = await rows<CatalogRow>(database, `SELECT ${CATALOG_COLUMNS} FROM photo_catalog WHERE id IN (${placeholders})`, ...ids);
  const byId = new Map(found.map((entry) => [entry.id, fromRow(entry)]));
  return ids.map((id) => byId.get(id)).filter((entry): entry is PhotoRef => Boolean(entry));
}

async function loadPhoto(database: D1Database, id: string): Promise<PhotoRef | null> {
  const found = await row<CatalogRow>(database, `SELECT ${CATALOG_COLUMNS} FROM photo_catalog WHERE id = ?1`, id);
  return found ? fromRow(found) : null;
}

/**
 * Words that carry no subject: articles and prepositions, and the filler every stock-photo
 * description has ("light", "clean", "room", "interior", "white"). English, because a photo
 * search is asked in English. A generic word must never carry a wrong photo: "dental treatment
 * room" and a bathroom both say "clean room", and the bathroom is worse than no photo at all.
 */
const PHOTO_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "that", "this", "its", "our", "your", "his", "her",
  "photo", "image", "picture", "shot", "view", "close", "closeup", "up", "light", "bright",
  "clean", "room", "interior", "white", "black", "background", "empty", "modern", "natural",
  "daylight", "minimal",
]);

/** The subject words of a query: its words with the stopwords and photo-filler words dropped. */
export function meaningfulPhotoWords(query: string): string[] {
  return normalizePhotoQuery(query)
    .split(" ")
    .filter((word) => word.length > 2 && !PHOTO_STOPWORDS.has(word));
}

/**
 * The rate-limit fallback: a word-overlap match over the catalogue's descriptions and tags. The
 * words are a fact (query tokens) and the overlap is arithmetic; which photo belongs to a query
 * stays the model's judgement. A wrong photo is worse than none, so a match must carry at least
 * two of the query's meaningful words AND at least half of them; anything less returns no result,
 * and the caller answers with the same "photos are unavailable" message the API path uses.
 */
export async function matchCatalog(database: D1Database, query: string, limit = 8): Promise<PhotoRef[]> {
  const words = meaningfulPhotoWords(query);
  if (!words.length) return [];
  const clauses = words.map((_, index) => `lower(description) LIKE ?${index + 1} OR lower(alt) LIKE ?${index + 1} OR lower(tags) LIKE ?${index + 1}`);
  const binds = words.map((word) => `%${word}%`);
  const found = await rows<CatalogRow>(
    database,
    `SELECT ${CATALOG_COLUMNS} FROM photo_catalog WHERE ${clauses.join(" OR ")} ORDER BY created_at DESC LIMIT ${CATALOG_MATCH_LIMIT}`,
    ...binds,
  );
  return found
    .map((entry) => {
      const photo = fromRow(entry);
      const haystack = [photo.description, photo.alt, ...photo.tags].join(" ").toLowerCase();
      const matched = words.filter((word) => haystack.includes(word)).length;
      return { photo, matched };
    })
    .filter((entry) => entry.matched >= 2 && entry.matched * 2 >= words.length)
    .sort((a, b) => b.matched - a.matched)
    .slice(0, limit)
    .map((entry) => entry.photo);
}

// --- Download notifications ------------------------------------------------------------------

/** How long one download ping may take: it records the use, it never holds a turn. */
export const PHOTO_DOWNLOAD_TIMEOUT_MS = 5_000;

export type DownloadDeliver = (key: string, url: string, signal?: AbortSignal) => Promise<{ ok: boolean; error?: string; rateLimited?: boolean }>;

async function deliverDownload(key: string, url: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string; rateLimited?: boolean }> {
  const timeout = AbortSignal.timeout(PHOTO_DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { authorization: `Client-ID ${key}` }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (response.ok) return { ok: true };
    // 403/429 is the library refusing for its rate limit: the caller stops the batch.
    return { ok: false, error: `HTTP ${response.status}`, rateLimited: response.status === 403 || response.status === 429 };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Queue one (site, photo) download notification; a repeated pair is left as it is. */
export async function enqueuePhotoDownload(database: D1Database, siteId: string, photoId: string, downloadLocation: string): Promise<void> {
  await database
    .prepare(
      `INSERT INTO photo_downloads (id, site_id, photo_id, download_location, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'queued', 0, ?5, ?5)
       ON CONFLICT (site_id, photo_id) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), siteId, photoId, downloadLocation, iso())
    .run();
}

/**
 * Send one queued notification now, so the requirement is met in the turn the photo is used.
 * It is at most one request per (site, photo): a pair already sent has no queued row. A failed
 * send stays queued for flushPhotoDownloads.
 */
async function sendQueuedNow(database: D1Database, key: string, siteId: string, photoId: string, deliver: DownloadDeliver): Promise<void> {
  try {
    const queued = await row<{ id: string; download_location: string }>(
      database,
      "SELECT id, download_location FROM photo_downloads WHERE site_id = ?1 AND photo_id = ?2 AND status = 'queued' LIMIT 1",
      siteId,
      photoId,
    );
    if (!queued) return;
    // Bounded to five seconds, and never thrown into the turn: a ping that does not answer stays
    // queued for flushPhotoDownloads.
    const outcome = await deliver(key, queued.download_location, AbortSignal.timeout(PHOTO_DOWNLOAD_TIMEOUT_MS));
    await database
      .prepare("UPDATE photo_downloads SET status = ?2, attempts = attempts + 1, error = ?3, updated_at = ?4 WHERE id = ?1")
      .bind(queued.id, outcome.ok ? "sent" : "queued", outcome.ok ? null : outcome.error ?? "not sent", iso())
      .run();
  } catch (error) {
    console.warn("[photos] download ping", error instanceof Error ? error.message : error);
  }
}

/**
 * The webmaster calls this after a turn, through waitUntil: it sends the queued download
 * notifications, at most PHOTO_DOWNLOADS_PER_RUN of them, all in parallel, and stops at the first
 * 403/429 so a rate-limited library is not hammered. Anything not sent (including the aborted
 * rest) stays queued for a later run. Best effort: a missing key or a refused request never fails
 * the turn.
 */
export async function flushPhotoDownloads(
  database: D1Database,
  deliver: DownloadDeliver = deliverDownload,
): Promise<{ sent: number; queued: number }> {
  const key = await setting("UNSPLASH_ACCESS_KEY");
  if (!key) return { sent: 0, queued: 0 };
  const pending = await rows<{ id: string; download_location: string }>(
    database,
    "SELECT id, download_location FROM photo_downloads WHERE status = 'queued' ORDER BY created_at LIMIT ?1",
    PHOTO_DOWNLOADS_PER_RUN,
  );
  if (!pending.length) return { sent: 0, queued: 0 };
  // The batch goes out in parallel; the first 403/429 aborts the rest, because the library is done
  // answering for now. Anything not sent stays queued for a later run.
  const controller = new AbortController();
  let sent = 0;
  await Promise.all(
    pending.map(async (entry) => {
      const outcome = await deliver(key, entry.download_location, controller.signal).catch(
        (): { ok: boolean; error?: string; rateLimited?: boolean } => ({ ok: false, error: "not sent" }),
      );
      if (outcome.ok) sent += 1;
      else if (outcome.rateLimited) controller.abort();
      await database
        .prepare("UPDATE photo_downloads SET status = ?2, attempts = attempts + 1, error = ?3, updated_at = ?4 WHERE id = ?1")
        .bind(entry.id, outcome.ok ? "sent" : "queued", outcome.ok ? null : outcome.error ?? "not sent", iso())
        .run();
    }),
  );
  return { sent, queued: pending.length - sent };
}

/** The value the webmaster writes into an image field, with the credit the front needs. */
function imageFieldValue(photo: PhotoRef, alt: string, caption?: string) {
  const separator = photo.raw.includes("?") ? "&" : "?";
  return {
    provider: "unsplash",
    id: photo.id,
    // Not "src": EmDash shows a value with a src as it is; the provider sizes meta.raw.
    previewUrl: `${photo.raw}${separator}w=400&q=60&auto=format&fit=max`,
    filename: `unsplash-${photo.id}.jpg`,
    mimeType: "image/jpeg",
    width: photo.width,
    height: photo.height,
    alt,
    caption: caption ?? `Photo by ${photo.photographer} on Unsplash`,
    ...(photo.color ? { dominantColor: photo.color } : {}),
    ...(photo.blurHash ? { blurhash: photo.blurHash } : {}),
    meta: {
      raw: photo.raw,
      photographer: photo.photographer,
      photographerUrl: photo.photographerUrl ?? undefined,
      photoUrl: photo.photoUrl ?? undefined,
    },
  };
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const withUtm = (url: string) => `${url}${url.includes("?") ? "&" : "?"}${UTM}`;

/** The credit HTML for a custom section: the photographer and Unsplash, each linked. */
function creditHtml(photo: PhotoRef, fallback: string): string {
  if (!photo.photographer) return `<p class="photo-credit">${escapeHtml(fallback)}</p>`;
  const name = photo.photographerUrl
    ? `<a href="${escapeHtml(withUtm(photo.photographerUrl))}" rel="noopener" target="_blank">${escapeHtml(photo.photographer)}</a>`
    : escapeHtml(photo.photographer);
  return `<p class="photo-credit">Photo: ${name} / <a href="https://unsplash.com/?${UTM}" rel="noopener" target="_blank">Unsplash</a></p>`;
}

/**
 * The design's own photo set, when it ships with one (front/src/designs/<id>/photos.json):
 * a list of {id, description, tags, raw, width, height, photographer}. The build prefers these
 * (no lookup, no rate limit, the designer's own choices); Unsplash search stays the fallback for
 * a design without a set, and tags are matched by plain word overlap, arranged by the model.
 */
export type DesignPhoto = {
  id: string;
  description: string;
  tags: string[];
  raw: string;
  width: number;
  height: number;
  photographer: string;
  photographerUrl?: string;
  photoUrl?: string;
  dominantColor?: string;
};
export type DesignPhotos = { credits: string; photos: DesignPhoto[] };

export async function designPhotoTools(credits: string, set: DesignPhotos, database?: D1Database, siteId?: string) {
  const key = await setting("UNSPLASH_ACCESS_KEY");
  const found = (query: string) => {
    const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
    return set.photos
      .map((photo) => ({ photo, score: photo.tags.concat(photo.description.toLowerCase().split(/[^a-z0-9]+/)).filter((tag) => words.some((word) => tag.includes(word) || word.includes(tag))).length }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((entry) => entry.photo);
  };
  const refOf = (photo: DesignPhoto): PhotoRef => ({
    id: photo.id,
    raw: photo.raw,
    width: photo.width,
    height: photo.height,
    color: photo.dominantColor ?? null,
    blurHash: null,
    description: photo.description,
    alt: photo.description,
    tags: photo.tags,
    photographer: photo.photographer,
    photographerUrl: photo.photographerUrl ?? null,
    photoUrl: photo.photoUrl ?? null,
    downloadLocation: `https://api.unsplash.com/photos/${encodeURIComponent(photo.raw.split("/photo-")[1]?.split("?")[0] ?? photo.id)}/download`,
  });
  const run = async (name: string, args: Record<string, unknown>): Promise<PhotoResult> => {
    if (name === "photo_search") {
      const query = String(args.query ?? "").slice(0, 120);
      const results = found(query);
      return {
        text: JSON.stringify(results.map((photo) => ({ photo_id: photo.id, description: photo.description, width: photo.width, height: photo.height, tags: photo.tags.slice(0, 6) }))),
        images: results.length ? [] : undefined,
      };
    }
    const id = String(args.photo_id ?? "");
    const photo = found(id).find((p) => p.id === id) ?? set.photos.find((p) => p.id === id);
    if (!photo) throw new Error(`photo ${id} is not in this design's photo set`);
    const alt = String(args.alt ?? photo.description).slice(0, 300);
    // Required by Unsplash when a photo is chosen: queued and sent once per (site, photo) when
    // the caller gives the database and site, otherwise sent best-effort as before.
    const ref = refOf(photo);
    if (key && database && siteId) await recordPhotoDownload(database, key, siteId, ref);
    else if (key) await fetch(ref.downloadLocation!, { headers: { authorization: `Client-ID ${key}` }, signal: photoTimeout() }).catch(() => undefined);
    return {
      text: JSON.stringify({
        image_field_value: imageFieldValue(ref, alt, set.credits || `Photo by ${photo.photographer} on Unsplash`),
        for_custom_section: {
          src: `${photo.raw}${photo.raw.includes("?") ? "&" : "?"}w=1600&q=40&auto=format,compress&fit=max`,
          credit_html: creditHtml(ref, set.credits),
        },
      }),
    };
  };
  return Object.assign(run, { unavailable: false });
}

/** Queue a download and try it once now; a pair already sent is never sent again. Never throws into the turn. */
async function recordPhotoDownload(database: D1Database, key: string, siteId: string, photo: PhotoRef, deliver: DownloadDeliver = deliverDownload): Promise<void> {
  try {
    const location = photo.downloadLocation ?? `${API}/photos/${encodeURIComponent(photo.id)}/download`;
    await enqueuePhotoDownload(database, siteId, photo.id, location);
    await sendQueuedNow(database, key, siteId, photo.id, deliver);
  } catch (error) {
    console.warn("[photos] could not record a download", error instanceof Error ? error.message : error);
  }
}

/** Small previews for the model to look at: about 320 px wide, a few KB each. */
const PREVIEW_WIDTH = 320;

async function preview(photo: PhotoRef): Promise<string | null> {
  const separator = photo.raw.includes("?") ? "&" : "?";
  const response = await fetch(`${photo.raw}${separator}w=${PREVIEW_WIDTH}&q=60&fm=jpg`, { signal: photoTimeout() }).catch(() => null);
  if (!response?.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/** The result shape the model reads for a search, unchanged: id, description, size, photographer. */
function searchResult(photo: PhotoRef) {
  return { photo_id: photo.id, description: photo.description, width: photo.width, height: photo.height, photographer: photo.photographer };
}

/**
 * One webmaster turn's photo tools. Search results are kept so using one costs no lookup. A search
 * is answered from the catalogue when it was made in the last 30 days, and from a word-overlap
 * match over the catalogue when the library is rate-limited; only otherwise is Unsplash called,
 * and every result it returns is stored. Once the library refuses for its rate limit, every later
 * call of the turn says so at once (`unavailable` is then true).
 */
export async function photoTools(database?: D1Database, siteId?: string) {
  const key = await setting("UNSPLASH_ACCESS_KEY");
  const seen = new Map<string, PhotoRef>();
  const state = { unavailable: false };

  const run = async (name: string, args: Record<string, unknown>): Promise<PhotoResult> => {
    try {
      return await runOne(name, args);
    } catch (error) {
      if (!(error instanceof PhotosUnavailable)) throw error;
      state.unavailable = true;
      return { text: UNAVAILABLE };
    }
  };
  return Object.assign(run, { get unavailable() { return state.unavailable; } });

  /** Show a search's photos to the model, with their previews. */
  async function present(query: string, photos: PhotoRef[]): Promise<PhotoResult> {
    for (const photo of photos) seen.set(photo.id, photo);
    const previews = await Promise.all(photos.map(preview));
    return {
      text: JSON.stringify(photos.map(searchResult)),
      images: photos.flatMap((photo, index) => (previews[index] ? [{ label: `photo_id ${photo.id} (search "${query}")`, dataUrl: previews[index]! }] : [])),
    };
  }

  async function runOne(name: string, args: Record<string, unknown>): Promise<PhotoResult> {
    if (!key) return { text: "Error: photos are not available on this site yet." };
    if (name === "photo_search") {
      const query = String(args.query ?? "").slice(0, 120);
      const orientation = ["landscape", "portrait", "squarish"].includes(String(args.orientation)) ? String(args.orientation) : "landscape";

      // 1. The same search, made in the last 30 days: its photos come from the catalogue.
      if (database) {
        const cached = await readQuery(database, query, orientation);
        if (cached) {
          const photos = await loadPhotos(database, cached);
          if (photos.length) return present(query, photos);
        }
        // 2. The library is rate-limited this turn: match the catalogue's words instead.
        if (state.unavailable) {
          const matched = await matchCatalog(database, query);
          if (matched.length) return present(query, matched);
          return { text: UNAVAILABLE };
        }
      } else if (state.unavailable) {
        return { text: UNAVAILABLE };
      }

      // 3. Ask Unsplash, and store everything it returns.
      try {
        const result = await unsplash<{ results: UnsplashPhoto[] }>(
          key,
          `/search/photos?query=${encodeURIComponent(query)}&per_page=8&orientation=${orientation}&content_filter=high`,
        );
        const photos = result.results.map(fromUnsplash);
        if (database) {
          await savePhotos(database, photos);
          await saveQuery(database, query, orientation, photos.map((photo) => photo.id));
        }
        return present(query, photos);
      } catch (error) {
        if (error instanceof PhotosUnavailable && database) {
          state.unavailable = true;
          const matched = await matchCatalog(database, query);
          if (matched.length) return present(query, matched);
        }
        throw error;
      }
    }

    // photo_use
    const id = String(args.photo_id ?? "");
    const photo = seen.get(id) ?? (database ? await loadPhoto(database, id) : null) ?? fromUnsplash(await unsplash<UnsplashPhoto>(key, `/photos/${encodeURIComponent(id)}`));
    const alt = String(args.alt ?? photo.alt ?? "").slice(0, 300);
    // Required by Unsplash when a photo is chosen: queued and sent once per (site, photo).
    if (database && siteId) await recordPhotoDownload(database, key, siteId, photo);
    else if (photo.downloadLocation) await fetch(photo.downloadLocation, { headers: { authorization: `Client-ID ${key}` }, signal: photoTimeout() }).catch(() => undefined);
    return {
      text: JSON.stringify({
        // Shown from Unsplash by the template's "unsplash" media provider, which also credits it.
        image_field_value: imageFieldValue(photo, alt),
        for_custom_section: {
          src: `${photo.raw}${photo.raw.includes("?") ? "&" : "?"}w=1600&q=40&auto=format,compress&fit=max`,
          credit_html: creditHtml(photo, `Photo by ${photo.photographer} on Unsplash`),
        },
      }),
    };
  }
}
