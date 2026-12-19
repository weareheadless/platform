/**
 * Sealed tenant app credentials, keyed by (customer, provider, kind).
 *
 * These are credentials an external app issued for one tenant (Wix's headless client, the Wix CLI
 * API key, and later Meta/Google). The value is AES-GCM sealed with the same key as
 * `site_connections.secret_sealed`, and the plaintext leaves this module only for the call that
 * needs it (a token mint or the gateway's publish credential request), never a log line or
 * container.
 */
import type { D1Database } from "./d1";
import { first } from "./db";
import { openSecretValue, sealSecretValue } from "./sealed-secrets";

export type TenantCredentialStatus = "active" | "blocked" | "revoked";

export type TenantCredentialRow = {
  customerId: string;
  provider: string;
  kind: string;
  ref: string;
  config: Record<string, unknown>;
  status: TenantCredentialStatus;
  verifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
};

type Row = {
  customer_id: string;
  provider: string;
  kind: string;
  ref: string;
  config_json: string | null;
  secret_sealed: string;
  status: TenantCredentialStatus;
  verified_at: string | null;
  last_error: string | null;
  updated_at: string;
};

function parseConfig(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function show(row: Row): TenantCredentialRow {
  return {
    customerId: row.customer_id,
    provider: row.provider,
    kind: row.kind,
    ref: row.ref,
    config: parseConfig(row.config_json),
    status: row.status,
    verifiedAt: row.verified_at,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

export type PutTenantCredentialInput = {
  customerId: string;
  provider: string;
  kind: string;
  secret: unknown;
  ref?: string;
  config?: Record<string, unknown> | null;
  connectedBy?: string | null;
  /** Defaults to active with verified_at = now; a failed save stores blocked + last_error. */
  status?: TenantCredentialStatus;
  verifiedAt?: string | null;
  lastError?: string | null;
};

/** Seal and store one credential. New writes always use the current key. */
export async function putTenantCredential(
  database: D1Database,
  input: PutTenantCredentialInput,
): Promise<TenantCredentialRow> {
  const now = new Date().toISOString();
  const status = input.status ?? "active";
  const verifiedAt = input.verifiedAt !== undefined ? input.verifiedAt : status === "active" ? now : null;
  const lastError = input.lastError ?? null;
  const lastErrorAt = lastError ? now : null;
  const sealed = await sealSecretValue(JSON.stringify(input.secret));
  await database
    .prepare(
      `INSERT INTO tenant_credentials
         (customer_id, provider, kind, ref, config_json, secret_sealed, status, connected_by, verified_at, last_error, last_error_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
       ON CONFLICT(customer_id, provider, kind) DO UPDATE SET
         ref = excluded.ref,
         config_json = excluded.config_json,
         secret_sealed = excluded.secret_sealed,
         status = excluded.status,
         connected_by = excluded.connected_by,
         verified_at = excluded.verified_at,
         last_error = excluded.last_error,
         last_error_at = excluded.last_error_at,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.customerId,
      input.provider,
      input.kind,
      input.ref ?? "",
      input.config ? JSON.stringify(input.config) : null,
      sealed,
      status,
      input.connectedBy ?? null,
      verifiedAt,
      lastError,
      lastErrorAt,
      now,
    )
    .run();
  return {
    customerId: input.customerId,
    provider: input.provider,
    kind: input.kind,
    ref: input.ref ?? "",
    config: input.config ?? {},
    status,
    verifiedAt,
    lastError,
    updatedAt: now,
  };
}

/** The sealed row for a credential, without opening it. Null when absent or revoked. */
export async function readTenantCredentialSealed(
  database: D1Database,
  customerId: string,
  provider: string,
  kind: string,
): Promise<{ row: TenantCredentialRow; sealed: string } | null> {
  const row = await first<Row>(
    database
      .prepare(
        "SELECT customer_id, provider, kind, ref, config_json, secret_sealed, status, verified_at, last_error, updated_at FROM tenant_credentials WHERE customer_id = ?1 AND provider = ?2 AND kind = ?3",
      )
      .bind(customerId, provider, kind),
  );
  if (!row || row.status === "revoked") return null;
  if (!row.secret_sealed) return null;
  return { row: show(row), sealed: row.secret_sealed };
}

/** Open one credential's secret for the caller that mints from it. */
export async function readTenantCredentialSecret<T>(
  database: D1Database,
  customerId: string,
  provider: string,
  kind: string,
): Promise<{ row: TenantCredentialRow; secret: T } | null> {
  const held = await readTenantCredentialSealed(database, customerId, provider, kind);
  if (!held) return null;
  try {
    return { row: held.row, secret: JSON.parse(await openSecretValue(held.sealed)) as T };
  } catch (error) {
    console.error("[tenant-credentials] cannot open credential", customerId, provider, kind, error instanceof Error ? error.message : "");
    return null;
  }
}
