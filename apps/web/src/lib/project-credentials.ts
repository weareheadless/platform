/**
 * The service credential CrawlSEO issued for one tenant's project.
 *
 * CrawlSEO keeps only a hash of a `cseo_` token, so the plaintext exists once, at issuance, and has
 * to be kept to be used. It is per project because CrawlSEO scopes it that way: the token reads and
 * writes exactly one project in exactly one workspace. That is the per-tenant secret the tenant
 * model allows, and it is the only one in this integration.
 *
 * At rest it is sealed with the site-token key (the same seal/open as `sites.mcp_token` and
 * `site_connections.secret_sealed`, including the old-key read during rotation). Every reader opens
 * the sealed column; nothing new is ever written in plaintext.
 *
 * Nothing here invents a token. `recordProjectCredential` is called with one the other app returned,
 * so a missing row means the credential was never issued — not that it was lost.
 */
import type { db } from "./db";
import { openSecretValue, sealSecretValue } from "./sealed-secrets";

export type ProjectCredential = {
  projectId: string;
  workspaceId: string;
  token: string;
  scopes: string[];
  issuedAt: string;
};

type Row = {
  project_id: string;
  workspace_id: string;
  token_sealed: string | null;
  scopes_json: string | null;
  issued_at: string;
};

const parseScopes = (json: string | null): string[] => {
  try {
    const parsed = JSON.parse(json ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    return [];
  }
};

/** Whether any credential row exists for the project (including a legacy plaintext row awaiting reseal). */
export async function hasProjectCredentialRow(
  database: Awaited<ReturnType<typeof db>>,
  projectId: string,
): Promise<boolean> {
  const row = await database
    .prepare("SELECT 1 AS present FROM project_credentials WHERE project_id = ?1")
    .bind(projectId)
    .first<{ present: number }>();
  return Boolean(row);
}

export async function readProjectCredential(
  database: Awaited<ReturnType<typeof db>>,
  projectId: string,
): Promise<ProjectCredential | null> {
  const row = await database
    .prepare("SELECT project_id, workspace_id, token_sealed, scopes_json, issued_at FROM project_credentials WHERE project_id = ?1")
    .bind(projectId)
    .first<Row>();
  // A legacy plaintext row that has not been through the reseal route has no sealed value yet: it
  // is not a usable credential until re-sealed, and no reader falls back to plaintext.
  if (!row || !row.token_sealed) return null;
  return {
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    token: await openSecretValue(row.token_sealed),
    scopes: parseScopes(row.scopes_json),
    issuedAt: row.issued_at,
  };
}

/**
 * The account's credential. The account is the key: the project and workspace ids are what CrawlSEO
 * issued with the token, kept beside it because the document API names them, not a mapping the
 * platform looks tenants up by.
 */
export async function readCustomerCredential(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
): Promise<ProjectCredential | null> {
  const row = await database
    .prepare(
      "SELECT project_id, workspace_id, token_sealed, scopes_json, issued_at FROM project_credentials WHERE customer_id = ?1",
    )
    .bind(customerId)
    .first<Row>();
  if (!row || !row.token_sealed) return null;
  return {
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    token: await openSecretValue(row.token_sealed),
    scopes: parseScopes(row.scopes_json),
    issuedAt: row.issued_at,
  };
}

/**
 * Follow a project that CrawlSEO moved to another workspace. The token is unchanged (CrawlSEO
 * reads a token's workspace from its project); the document API names the workspace, so the
 * stored id must match. Returns whether a row changed.
 */
export async function refreshCredentialWorkspace(
  database: Awaited<ReturnType<typeof db>>,
  projectId: string,
  workspaceId: string,
): Promise<boolean> {
  const result = await database
    .prepare("UPDATE project_credentials SET workspace_id = ?2 WHERE project_id = ?1 AND workspace_id != ?2")
    .bind(projectId, workspaceId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Record a token the other app returned. Re-issuing replaces the row: the old token no longer works. */
export async function recordProjectCredential(
  database: Awaited<ReturnType<typeof db>>,
  credential: ProjectCredential,
  note: string | null = null,
  customerId: string | null = null,
): Promise<void> {
  await database.batch([
    // One credential per account: a re-issued project id replaces the account's old row.
    ...(customerId
      ? [
          database
            .prepare("DELETE FROM project_credentials WHERE customer_id = ?1 AND project_id != ?2")
            .bind(customerId, credential.projectId),
        ]
      : []),
    database
      .prepare(
        `INSERT INTO project_credentials (project_id, workspace_id, token_sealed, token, scopes_json, issued_at, note, customer_id)
         VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7)
         ON CONFLICT(project_id) DO UPDATE SET
           workspace_id = excluded.workspace_id, token_sealed = excluded.token_sealed, token = NULL,
           scopes_json = excluded.scopes_json, issued_at = excluded.issued_at, note = excluded.note,
           customer_id = COALESCE(excluded.customer_id, project_credentials.customer_id)`,
      )
      .bind(
        credential.projectId,
        credential.workspaceId,
        await sealSecretValue(credential.token),
        JSON.stringify(credential.scopes),
        credential.issuedAt,
        note,
        customerId,
      ),
  ]);
}
