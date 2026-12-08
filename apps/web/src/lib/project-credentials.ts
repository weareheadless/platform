/**
 * The service credential CrawlSEO issued for one tenant's project.
 *
 * CrawlSEO keeps only a hash of a `cseo_` token, so the plaintext exists once, at issuance, and has
 * to be kept to be used. It is per project because CrawlSEO scopes it that way: the token reads and
 * writes exactly one project in exactly one workspace. That is the per-tenant secret the tenant
 * model allows, and it is the only one in this integration.
 *
 * Nothing here invents a token. `recordProjectCredential` is called with one the other app returned,
 * so a missing row means the credential was never issued — not that it was lost.
 */
import type { db } from "./db";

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
  token: string;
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

const fromRow = (row: Row): ProjectCredential => ({
  projectId: row.project_id,
  workspaceId: row.workspace_id,
  token: row.token,
  scopes: parseScopes(row.scopes_json),
  issuedAt: row.issued_at,
});

export async function readProjectCredential(
  database: Awaited<ReturnType<typeof db>>,
  projectId: string,
): Promise<ProjectCredential | null> {
  const row = await database
    .prepare("SELECT project_id, workspace_id, token, scopes_json, issued_at FROM project_credentials WHERE project_id = ?1")
    .bind(projectId)
    .first<Row>();
  return row ? fromRow(row) : null;
}

/** Record a token the other app returned. Re-issuing replaces the row: the old token no longer works. */
export async function recordProjectCredential(
  database: Awaited<ReturnType<typeof db>>,
  credential: ProjectCredential,
  note: string | null = null,
): Promise<void> {
  await database
    .prepare(
      `INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at, note)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(project_id) DO UPDATE SET
         workspace_id = excluded.workspace_id, token = excluded.token,
         scopes_json = excluded.scopes_json, issued_at = excluded.issued_at, note = excluded.note`,
    )
    .bind(
      credential.projectId,
      credential.workspaceId,
      credential.token,
      JSON.stringify(credential.scopes),
      credential.issuedAt,
      note,
    )
    .run();
}
