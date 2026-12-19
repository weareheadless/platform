/**
 * The owner's business, as the owner said it.
 *
 * One record per business, written by the intake conversation and then owned by the site. It is
 * the app's own copy on purpose: the webmaster builds from it, the SEO lane is given a projection
 * of it, and the owner can change it later without being asked the same questions again.
 *
 * The limits here are CrawlSEO's `SiteProfile` limits, copied rather than discovered: a profile
 * that saves here must always be one their validation accepts, or a sync fails after the owner
 * has already moved on.
 */
import { all, db, first, nowIso } from "./db";

export type ProfilePhoto = {
  /** Where the bytes are until the site exists (the snapshots bucket, owner-media/). */
  key: string;
  filename: string;
  contentType: string;
  size: number;
  alt: string | null;
};

export type BusinessProfile = {
  id: string;
  customer_id: string;
  site_id: string | null;
  status: "draft" | "ready";
  name: string | null;
  language: string | null;
  audience: string | null;
  market: string | null;
  brand_voice: string | null;
  services: string[];
  topics: string[];
  goals: string[];
  competitors: string[];
  /** Short statements the owner actually made. A writer may use these; it may use nothing else. */
  facts: string[];
  /** The words the first build reads. */
  brief: string | null;
  photos: ProfilePhoto[];
  /** How the last push to the other tools went (context-sync.ts). Null before the first push. */
  sync_state: "synced" | "not-connected" | "failed" | null;
  sync_detail: string | null;
  synced_at: string | null;
  /**
   * The identity of this declaration, not of the row. It moves only when the declared words change,
   * so "the revision this piece was written from" is answerable, and a save that changed nothing
   * does not open a revision in the knowledge document.
   */
  revision: number;
  /** What the last publication sent, as `PublishedContext`: the values, and what it withdrew. */
  published_json: string | null;
  /** Where the knowledge document publication got to. Null before the first attempt. */
  knowledge_document_id: string | null;
  knowledge_revision: number | null;
  knowledge_state: "published" | "unchanged" | "not-connected" | "not-credentialed" | "failed" | null;
  knowledge_detail: string | null;
  knowledge_published_at: string | null;
  created_at: string;
  updated_at: string;
};

type Row = Omit<BusinessProfile, "services" | "topics" | "goals" | "competitors" | "facts" | "photos"> & {
  services_json: string | null;
  topics_json: string | null;
  goals_json: string | null;
  competitors_json: string | null;
  facts_json: string | null;
  photos_json: string | null;
};

const COLUMNS =
  "id, customer_id, site_id, status, name, language, audience, market, brand_voice, services_json, topics_json, goals_json, competitors_json, facts_json, brief, photos_json, sync_state, sync_detail, synced_at, revision, published_json, knowledge_document_id, knowledge_revision, knowledge_state, knowledge_detail, knowledge_published_at, created_at, updated_at";

const list = (json: string | null): string[] => {
  try {
    const parsed = JSON.parse(json ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && Boolean(item.trim())) : [];
  } catch {
    return [];
  }
};

function fromRow(row: Row): BusinessProfile {
  return {
    ...row,
    services: list(row.services_json),
    topics: list(row.topics_json),
    goals: list(row.goals_json),
    competitors: list(row.competitors_json),
    facts: list(row.facts_json),
    photos: (() => {
      try {
        const parsed = JSON.parse(row.photos_json ?? "[]");
        return Array.isArray(parsed) ? (parsed as ProfilePhoto[]).filter((photo) => photo && typeof photo.key === "string") : [];
      } catch {
        return [];
      }
    })(),
  };
}

/** The profile the owner is working on for this account (the newest draft or site profile). */
export async function readProfile(database: Awaited<ReturnType<typeof db>>, customerId: string): Promise<BusinessProfile | null> {
  const row = await first<Row>(
    database.prepare(`SELECT ${COLUMNS} FROM business_profiles WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 1`).bind(customerId),
  );
  return row ? fromRow(row) : null;
}

/** The draft the owner is answering right now, if there is one. */
export async function readDraft(database: Awaited<ReturnType<typeof db>>, customerId: string): Promise<BusinessProfile | null> {
  const row = await first<Row>(
    database
      .prepare(`SELECT ${COLUMNS} FROM business_profiles WHERE customer_id = ?1 AND site_id IS NULL ORDER BY created_at DESC LIMIT 1`)
      .bind(customerId),
  );
  return row ? fromRow(row) : null;
}

export async function readProfileById(database: Awaited<ReturnType<typeof db>>, id: string): Promise<BusinessProfile | null> {
  const row = await first<Row>(database.prepare(`SELECT ${COLUMNS} FROM business_profiles WHERE id = ?1`).bind(id));
  return row ? fromRow(row) : null;
}

export async function readProfileForSite(database: Awaited<ReturnType<typeof db>>, siteId: string): Promise<BusinessProfile | null> {
  const row = await first<Row>(database.prepare(`SELECT ${COLUMNS} FROM business_profiles WHERE site_id = ?1 LIMIT 1`).bind(siteId));
  return row ? fromRow(row) : null;
}

/** A fresh draft for this account. The intake writes into it as the owner answers. */
export async function createProfile(database: Awaited<ReturnType<typeof db>>, customerId: string): Promise<BusinessProfile> {
  const id = crypto.randomUUID();
  await database
    .prepare("INSERT INTO business_profiles (id, customer_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)")
    .bind(id, customerId, nowIso())
    .run();
  return (await readProfileById(database, id))!;
}

/** What the intake may write, field by field. Nothing here invents a value: absent stays absent. */
export type ProfilePatch = Partial<{
  name: string | null;
  language: string | null;
  audience: string | null;
  market: string | null;
  brand_voice: string | null;
  services: string[];
  topics: string[];
  goals: string[];
  competitors: string[];
  facts: string[];
  brief: string | null;
  photos: ProfilePhoto[];
  site_id: string | null;
  status: "draft" | "ready";
}>;

const clip = (value: string | null | undefined, max: number): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
};

/** Trimmed, de-duplicated, capped — the shape both this app and CrawlSEO accept. */
export function cleanList(values: string[] | undefined, max: number, maxLength = 120): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values ?? []) {
    const text = String(value).replace(/\s+/g, " ").trim().slice(0, maxLength);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

export async function saveProfile(database: Awaited<ReturnType<typeof db>>, id: string, patch: ProfilePatch): Promise<BusinessProfile | null> {
  const current = await readProfileById(database, id);
  if (!current) return null;
  const next = {
    name: patch.name === undefined ? current.name : clip(patch.name, 120),
    language: patch.language === undefined ? current.language : clip(patch.language, 16),
    audience: patch.audience === undefined ? current.audience : clip(patch.audience, 300),
    market: patch.market === undefined ? current.market : clip(patch.market, 120),
    brand_voice: patch.brand_voice === undefined ? current.brand_voice : clip(patch.brand_voice, 500),
    services: patch.services === undefined ? current.services : cleanList(patch.services, 12),
    topics: patch.topics === undefined ? current.topics : cleanList(patch.topics, 12),
    goals: patch.goals === undefined ? current.goals : cleanList(patch.goals, 12),
    competitors: patch.competitors === undefined ? current.competitors : cleanList(patch.competitors, 12),
    facts: patch.facts === undefined ? current.facts : cleanList(patch.facts, 24, 300),
    brief: patch.brief === undefined ? current.brief : clip(patch.brief, 4000),
    photos: patch.photos === undefined ? current.photos : patch.photos,
    site_id: patch.site_id === undefined ? current.site_id : patch.site_id,
    status: patch.status === undefined ? current.status : patch.status,
  };
  await database
    .prepare(
      `UPDATE business_profiles SET name = ?2, language = ?3, audience = ?4, market = ?5, brand_voice = ?6,
         services_json = ?7, topics_json = ?8, goals_json = ?9, competitors_json = ?10, facts_json = ?11,
         brief = ?12, photos_json = ?13, site_id = ?14, status = ?16, updated_at = ?15 WHERE id = ?1`,
    )
    .bind(
      id,
      next.name,
      next.language,
      next.audience,
      next.market,
      next.brand_voice,
      JSON.stringify(next.services),
      JSON.stringify(next.topics),
      JSON.stringify(next.goals),
      JSON.stringify(next.competitors),
      JSON.stringify(next.facts),
      next.brief,
      JSON.stringify(next.photos),
      next.site_id,
      nowIso(),
      next.status,
    )
    .run();
  return readProfileById(database, id);
}

/**
 * The words the first build reads: the owner's own description, then the facts they stated.
 *
 * Written as a brief because that is what the build already takes, and stated as facts because a
 * writer may use these and nothing else. A field the owner never gave is left out, not guessed.
 */
export function briefFrom(profile: BusinessProfile): string {
  const lines: string[] = [];
  if (profile.brief?.trim()) lines.push(profile.brief.trim());
  if (profile.name) lines.push(`Business name: ${profile.name}`);
  if (profile.market) lines.push(`Where: ${profile.market}`);
  if (profile.audience) lines.push(`Who it is for: ${profile.audience}`);
  if (profile.brand_voice) lines.push(`How it should sound: ${profile.brand_voice}`);
  if (profile.services.length) lines.push(`What they offer: ${profile.services.join("; ")}`);
  if (profile.facts.length) lines.push(`Facts the owner gave (use only these): ${profile.facts.join("; ")}`);
  if (profile.photos.length) lines.push(`The owner sent ${profile.photos.length} photo(s) of the business; they are in the site's media library.`);
  return lines.join("\n");
}

/** The owner's own answers, in the shape the autopilot's readings take (lib/idea-implement.ts). */
export function ownerRecord(profile: BusinessProfile | null): { market: string | null; goals: string[]; facts: string[] } | null {
  if (!profile) return null;
  return { market: profile.market, goals: profile.goals, facts: profile.facts };
}

/**
 * The body the SEO lane is given. Only the fields the owner actually gave: an empty list is sent
 * as absent, never as "[]", so a tool never sees a cleared field it did not ask about.
 *
 * The limits are CrawlSEO's, and they are applied here rather than left to a 400 there: the
 * owner's record is written in their own words and may run long, and a save that fails because
 * the thirteenth service does not fit is a sync the owner can never fix. The first entries are
 * the ones the owner listed first, and the full list stays here.
 */
const LIMITS: Record<string, [entries: number, chars: number]> = {
  services: [12, 120],
  topics: [12, 120],
  goals: [12, 120],
  competitors: [12, 120],
};

const trimmed = (value: string, chars: number) => value.trim().slice(0, chars).trim();

export function crawlseoProjection(profile: BusinessProfile): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const list = (name: string, values: string[]): string[] => {
    const [entries, chars] = LIMITS[name] ?? [12, 120];
    return values.map((value) => trimmed(value, chars)).filter(Boolean).slice(0, entries);
  };
  if (profile.language && profile.language.trim().length >= 2) body.language = profile.language.trim().slice(0, 16);
  if (profile.audience) body.audience = trimmed(profile.audience, 300);
  if (profile.market) body.market = trimmed(profile.market, 120);
  if (profile.brand_voice) body.brandVoice = trimmed(profile.brand_voice, 500);
  if (list("services", profile.services).length) body.services = list("services", profile.services);
  if (list("topics", profile.topics).length) body.topics = list("topics", profile.topics);
  if (list("goals", profile.goals).length) body.goals = list("goals", profile.goals);
  if (list("competitors", profile.competitors).length) body.competitors = list("competitors", profile.competitors);
  return body;
}

// --- The conversation ------------------------------------------------------------------------

export type IntakeMessage = { id: string; role: "owner" | "assistant"; body: string; created_at: string };

export async function readIntake(database: Awaited<ReturnType<typeof db>>, profileId: string): Promise<IntakeMessage[]> {
  return all<IntakeMessage>(
    database.prepare("SELECT id, role, body, created_at FROM intake_messages WHERE profile_id = ?1 ORDER BY created_at, rowid").bind(profileId),
  );
}

export async function addIntakeMessage(
  database: Awaited<ReturnType<typeof db>>,
  profileId: string,
  role: "owner" | "assistant",
  body: string,
): Promise<IntakeMessage> {
  const id = crypto.randomUUID();
  await database
    .prepare("INSERT INTO intake_messages (id, profile_id, role, body, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(id, profileId, role, body.slice(0, 20_000), nowIso())
    .run();
  return { id, role, body, created_at: nowIso() };
}
