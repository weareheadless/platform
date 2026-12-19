/**
 * AES-GCM sealing for credentials kept in D1 (`sites.mcp_token` and
 * `site_connections.secret_sealed`).
 *
 * Rotation keeps both master keys readable at once: the new key is a Secrets Store binding
 * (`SITE_TOKEN_KEY_STORE` -> store secret `site-token-key`) and the old key is still the classic
 * Worker secret `SITE_TOKEN_KEY`. New values are always sealed with the new key; opening tries
 * the new key first and falls back to the old one until `POST /api/ops/reseal-site-secrets`
 * has re-sealed every row and the rollout deletes the old Worker secret.
 */
import type { D1Database } from "./d1";
import { setting } from "./env";

/** Binding name for the Secrets Store secret `site-token-key` (distinct from the classic secret). */
export const SITE_TOKEN_KEY_BINDING = "SITE_TOKEN_KEY_STORE";
/** The classic Worker secret kept only for reading rows sealed before the rollout. */
export const SITE_TOKEN_KEY_CLASSIC = "SITE_TOKEN_KEY";

export type SealedKeyState = "current" | "old" | "unreadable";

export type TableResealCounts = {
  total: number;
  current: number;
  old: number;
  unreadable: number;
  resealed: number;
  conflicts: number;
  /** Rows still holding a legacy plaintext value (project_credentials.token). */
  legacy: number;
};

export type ResealReport = {
  dryRun: boolean;
  sites: TableResealCounts;
  siteConnections: TableResealCounts;
  projectCredentials: TableResealCounts;
  siteAgents: TableResealCounts;
  oldKey: number;
  unreadable: number;
};

const imported = new Map<string, Promise<CryptoKey>>();

function decodeBase64(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function keyFor(raw: string): Promise<CryptoKey> {
  let key = imported.get(raw);
  if (!key) {
    key = crypto.subtle.importKey("raw", decodeBase64(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
    imported.set(raw, key);
  }
  return key;
}

async function rawSetting(name: string): Promise<string | undefined> {
  try {
    const value = (await setting(name))?.trim();
    return value || undefined;
  } catch {
    // A missing Secrets Store secret can fail get(); the rotation still reads with the other key.
    return undefined;
  }
}

async function newTokenKey(): Promise<CryptoKey> {
  const raw = await rawSetting(SITE_TOKEN_KEY_BINDING);
  if (!raw) {
    throw new Error(`${SITE_TOKEN_KEY_BINDING} (Secrets Store site-token-key) is not configured on the Worker`);
  }
  return keyFor(raw);
}

async function oldTokenKey(): Promise<CryptoKey | null> {
  const raw = await rawSetting(SITE_TOKEN_KEY_CLASSIC);
  return raw ? keyFor(raw) : null;
}

function sealedParts(sealed: string): { iv: Uint8Array; payload: Uint8Array } {
  const [ivPart, payloadPart] = sealed.split(".");
  if (!ivPart || !payloadPart) throw new Error("sealed value is malformed");
  return { iv: decodeBase64(ivPart), payload: decodeBase64(payloadPart) };
}

async function encryptWith(key: CryptoKey, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  return `${encodeBase64(iv)}.${encodeBase64(sealed)}`;
}

async function decryptWith(key: CryptoKey, sealed: string): Promise<string> {
  const { iv, payload } = sealedParts(sealed);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, payload));
}

async function classify(sealed: string): Promise<{ state: SealedKeyState; value?: string }> {
  try {
    const key = await newTokenKey();
    try {
      return { state: "current", value: await decryptWith(key, sealed) };
    } catch {
      // A row sealed before the rotation is expected to fail under the new key.
    }
  } catch {
    // No new key configured: still try the old one for reading.
  }
  try {
    const key = await oldTokenKey();
    if (key) {
      try {
        return { state: "old", value: await decryptWith(key, sealed) };
      } catch {
        // fall through to unreadable
      }
    }
  } catch {
    // fall through
  }
  return { state: "unreadable" };
}

/** Seal a value with the new Secrets Store key. Never falls back to the old key. */
export async function sealSecretValue(value: string): Promise<string> {
  return encryptWith(await newTokenKey(), value);
}

/** Open a sealed value: try the new key first, then the old classic key. */
export async function openSecretValue(sealed: string): Promise<string> {
  const result = await classify(sealed);
  if (result.value === undefined) throw new Error("could not unseal value with the configured site token keys");
  return result.value;
}

async function scanTable(
  database: D1Database,
  table: "sites" | "site_connections",
): Promise<Array<{ id: string; column: string; sealed: string; state: SealedKeyState; value?: string }>> {
  const sql =
    table === "sites"
      ? "SELECT id, mcp_token FROM sites WHERE mcp_token IS NOT NULL AND mcp_token != ''"
      : "SELECT site_id AS id, secret_sealed FROM site_connections WHERE secret_sealed IS NOT NULL AND secret_sealed != ''";
  const rows = (await database.prepare(sql).all<{ id: string; [key: string]: unknown }>()).results;
  const column = table === "sites" ? "mcp_token" : "secret_sealed";
  const out: Array<{ id: string; column: string; sealed: string; state: SealedKeyState; value?: string }> = [];
  for (const row of rows) {
    const sealed = String(row[column] ?? "");
    if (!sealed) continue;
    const result = await classify(sealed);
    out.push({ id: row.id, column, sealed, state: result.state, value: result.value });
  }
  return out;
}

async function summarize(
  database: D1Database,
  table: "sites" | "site_connections",
): Promise<{ rowStates: Array<{ id: string; column: string; sealed: string; state: SealedKeyState; value?: string }>; counts: TableResealCounts }> {
  const rowStates = await scanTable(database, table);
  const counts: TableResealCounts = {
    total: rowStates.length,
    current: rowStates.filter((row) => row.state === "current").length,
    old: rowStates.filter((row) => row.state === "old").length,
    unreadable: rowStates.filter((row) => row.state === "unreadable").length,
    resealed: 0,
    conflicts: 0,
    legacy: 0,
  };
  return { rowStates, counts };
}

async function resealTable(
  database: D1Database,
  table: "sites" | "site_connections",
): Promise<TableResealCounts> {
  const { rowStates, counts } = await summarize(database, table);
  const newKey = await newTokenKey();
  for (const row of rowStates) {
    if (row.state === "unreadable" || row.value === undefined) continue;
    const sealed = await encryptWith(newKey, row.value);
    const sql =
      table === "sites"
        ? "UPDATE sites SET mcp_token = ?2 WHERE id = ?1 AND mcp_token = ?3"
        : "UPDATE site_connections SET secret_sealed = ?2 WHERE site_id = ?1 AND secret_sealed = ?3";
    const result = await database.prepare(sql).bind(row.id, sealed, row.sealed).run();
    if ((result.meta?.changes ?? 0) > 0) counts.resealed += 1;
    else counts.conflicts += 1;
  }
  if (counts.resealed > 0) {
    const after = await summarize(database, table);
    counts.current = after.counts.current;
    counts.old = after.counts.old;
    counts.unreadable = after.counts.unreadable;
  }
  return counts;
}

type ProjectCredentialResealRow = { projectId: string; sealed: string | null; plaintext: string | null; state: SealedKeyState };

async function scanProjectCredentials(database: D1Database): Promise<ProjectCredentialResealRow[]> {
  const rows = (
    await database
      .prepare(
        "SELECT project_id, token_sealed, token FROM project_credentials WHERE (token_sealed IS NOT NULL AND token_sealed != '') OR (token IS NOT NULL AND token != '')",
      )
      .all<{ project_id: string; token_sealed: string | null; token: string | null }>()
  ).results;
  const out: ProjectCredentialResealRow[] = [];
  for (const row of rows) {
    const sealed = row.token_sealed ?? "";
    if (sealed) {
      const result = await classify(sealed);
      out.push({ projectId: row.project_id, sealed, plaintext: null, state: result.state });
    } else if (row.token) {
      // Legacy plaintext token from before the seal rollout: migrated by apply, counted on dry-run.
      out.push({ projectId: row.project_id, sealed: null, plaintext: row.token, state: "unreadable" });
    }
  }
  return out;
}

async function projectCredentialCounts(database: D1Database): Promise<TableResealCounts> {
  const rows = await scanProjectCredentials(database);
  const sealed = rows.filter((row) => row.sealed !== null);
  return {
    total: sealed.length,
    current: sealed.filter((row) => row.state === "current").length,
    old: sealed.filter((row) => row.state === "old").length,
    unreadable: sealed.filter((row) => row.state === "unreadable").length,
    resealed: 0,
    conflicts: 0,
    legacy: rows.filter((row) => row.sealed === null).length,
  };
}

async function resealProjectCredentials(database: D1Database, apply: boolean): Promise<TableResealCounts> {
  const counts = await projectCredentialCounts(database);
  if (!apply) return counts;
  const rows = await scanProjectCredentials(database);
  const newKey = await newTokenKey();
  let resealed = 0;
  let conflicts = 0;
  for (const row of rows) {
    if (row.sealed) {
      if (row.state === "unreadable") continue;
      // The plaintext was classified above; re-decrypt to get the value without widening classify.
      const value = (await classify(row.sealed)).value;
      if (value === undefined) continue;
      const sealed = await encryptWith(newKey, value);
      const result = await database
        .prepare("UPDATE project_credentials SET token_sealed = ?2, token = NULL WHERE project_id = ?1 AND token_sealed = ?3")
        .bind(row.projectId, sealed, row.sealed)
        .run();
      if ((result.meta?.changes ?? 0) > 0) resealed += 1;
      else conflicts += 1;
    } else if (row.plaintext) {
      const sealed = await encryptWith(newKey, row.plaintext);
      const result = await database
        .prepare(
          "UPDATE project_credentials SET token_sealed = ?2, token = NULL WHERE project_id = ?1 AND token = ?3 AND (token_sealed IS NULL OR token_sealed = '')",
        )
        .bind(row.projectId, sealed, row.plaintext)
        .run();
      if ((result.meta?.changes ?? 0) > 0) resealed += 1;
      else conflicts += 1;
    }
  }
  if (resealed > 0) {
    const after = await projectCredentialCounts(database);
    return { ...after, resealed, conflicts };
  }
  return { ...counts, conflicts };
}

type SiteAgentResealRow = { siteId: string; sealed: string | null; plaintext: string | null; state: SealedKeyState };

async function scanSiteAgents(database: D1Database): Promise<SiteAgentResealRow[]> {
  const rows = (
    await database
      .prepare(
        "SELECT site_id, token_sealed, token FROM site_agents WHERE (token_sealed IS NOT NULL AND token_sealed != '') OR (token IS NOT NULL AND token != '')",
      )
      .all<{ site_id: string; token_sealed: string | null; token: string | null }>()
  ).results;
  const out: SiteAgentResealRow[] = [];
  for (const row of rows) {
    const sealed = row.token_sealed ?? "";
    if (sealed) {
      const result = await classify(sealed);
      out.push({ siteId: row.site_id, sealed, plaintext: null, state: result.state });
    } else if (row.token) {
      out.push({ siteId: row.site_id, sealed: null, plaintext: row.token, state: "unreadable" });
    }
  }
  return out;
}

async function siteAgentCounts(database: D1Database): Promise<TableResealCounts> {
  const rows = await scanSiteAgents(database);
  const sealed = rows.filter((row) => row.sealed !== null);
  return {
    total: sealed.length,
    current: sealed.filter((row) => row.state === "current").length,
    old: sealed.filter((row) => row.state === "old").length,
    unreadable: sealed.filter((row) => row.state === "unreadable").length,
    resealed: 0,
    conflicts: 0,
    legacy: rows.filter((row) => row.sealed === null).length,
  };
}

async function resealSiteAgents(database: D1Database, apply: boolean): Promise<TableResealCounts> {
  const counts = await siteAgentCounts(database);
  if (!apply) return counts;
  const rows = await scanSiteAgents(database);
  const newKey = await newTokenKey();
  let resealed = 0;
  let conflicts = 0;
  for (const row of rows) {
    if (row.sealed) {
      if (row.state === "unreadable") continue;
      const value = (await classify(row.sealed)).value;
      if (value === undefined) continue;
      const sealed = await encryptWith(newKey, value);
      const result = await database
        .prepare("UPDATE site_agents SET token_sealed = ?2, token = NULL WHERE site_id = ?1 AND token_sealed = ?3")
        .bind(row.siteId, sealed, row.sealed)
        .run();
      if ((result.meta?.changes ?? 0) > 0) resealed += 1;
      else conflicts += 1;
    } else if (row.plaintext) {
      const sealed = await encryptWith(newKey, row.plaintext);
      const result = await database
        .prepare(
          "UPDATE site_agents SET token_sealed = ?2, token = NULL WHERE site_id = ?1 AND token = ?3 AND (token_sealed IS NULL OR token_sealed = '')",
        )
        .bind(row.siteId, sealed, row.plaintext)
        .run();
      if ((result.meta?.changes ?? 0) > 0) resealed += 1;
      else conflicts += 1;
    }
  }
  if (resealed > 0) {
    const after = await siteAgentCounts(database);
    return { ...after, resealed, conflicts };
  }
  return { ...counts, conflicts };
}

/**
 * Count rows by key, and with `apply` re-seal every readable row under the new key. Only counts
 * leave this function; no sealed value, plaintext or row id is ever returned.
 */
export async function resealSiteSecrets(database: D1Database, options: { apply?: boolean } = {}): Promise<ResealReport> {
  const apply = options.apply === true;
  // Verify the new key exists before reporting a dry-run as ready to apply.
  await newTokenKey();
  let sites: TableResealCounts;
  let siteConnections: TableResealCounts;
  if (apply) {
    sites = await resealTable(database, "sites");
    siteConnections = await resealTable(database, "site_connections");
  } else {
    sites = (await summarize(database, "sites")).counts;
    siteConnections = (await summarize(database, "site_connections")).counts;
  }
  const projectCredentials = await resealProjectCredentials(database, apply);
  const siteAgents = await resealSiteAgents(database, apply);
  return {
    dryRun: !apply,
    sites,
    siteConnections,
    projectCredentials,
    siteAgents,
    oldKey: sites.old + siteConnections.old + projectCredentials.old + siteAgents.old,
    unreadable: sites.unreadable + siteConnections.unreadable + projectCredentials.unreadable + siteAgents.unreadable,
  };
}
