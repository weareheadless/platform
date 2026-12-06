/**
 * Site-wide code written by the webmaster, stored as content: the `code` collection's
 * `site` entry. CSS for the whole site, HTML for the end of <head> (fonts, meta, scripts)
 * and for the end of <body>. A draft shows on its preview link; nothing needs a build.
 */
import { getEmDashEntry } from "emdash";

export type SiteCode = { css: string; head: string; bodyEnd: string };

export async function resolveCode(): Promise<SiteCode> {
	try {
		const { entry } = await getEmDashEntry("code", "site");
		const data = (entry?.data ?? {}) as { css?: string; head_html?: string; body_end_html?: string };
		return { css: data.css ?? "", head: data.head_html ?? "", bodyEnd: data.body_end_html ?? "" };
	} catch {
		return { css: "", head: "", bodyEnd: "" };
	}
}
