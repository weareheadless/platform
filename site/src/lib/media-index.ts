/**
 * One additive index for EmDash's own media deduplication lookup:
 * `SELECT * FROM media WHERE content_hash = ? AND status = ?`
 * (MediaRepository.findByContentHash in the emdash package).
 *
 * Two release paths must create it, and both must use this one statement rather than a copy:
 * - existing engines: site/src/lib/schema-sync.ts runs it through Kysely's sql.raw on every
 *   sync, so an owner's already-provisioned database gains it with the next release;
 * - new sites: packages/sites/scripts/release.mjs appends it to the exported empty.sql, so a
 *   database imported from that file has it before the first request.
 *
 * `IF NOT EXISTS` keeps both paths idempotent: a second sync, a re-import or a re-release is a
 * no-op, and the index is never dropped. Only a static statement may be passed to sql.raw.
 *
 * This file deliberately has no imports, so the release script can read the constant without
 * pulling engine modules into its build.
 */
export const MEDIA_CONTENT_HASH_STATUS_INDEX_SQL =
	"CREATE INDEX IF NOT EXISTS wh_media_content_hash_status ON media(content_hash, status)";

export function withMediaIndex(exported: string): string {
	return `${exported.trimEnd()}\n\n${MEDIA_CONTENT_HASH_STATUS_INDEX_SQL};\n`;
}
