/**
 * Site-wide CSS and head/body HTML are code (SITE-STANDARD rules 1 and 2): they live in
 * `src/site/config.ts` (or the repository's stylesheets), never in a CMS collection.
 */
import { SITE_CONFIG } from "../site/config";

export type SiteCode = { css: string; head: string; bodyEnd: string };

export async function resolveCode(): Promise<SiteCode> {
	const code = SITE_CONFIG.code ?? {};
	return { css: code.css ?? "", head: code.head ?? "", bodyEnd: code.bodyEnd ?? "" };
}
