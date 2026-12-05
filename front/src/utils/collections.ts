/**
 * The content collections the site lists (headless: the owner edits them in Content, the pages
 * only arrange them). Published entries, newest first.
 */
import { getEmDashCollection } from "emdash";

export const LISTABLE = { products: "/products", posts: "/blog", testimonials: null, faqs: null } as const;
export type Listable = keyof typeof LISTABLE;

export async function entriesOf(source: Listable, limit?: number | null) {
	const { entries } = await getEmDashCollection(source as never, {
		...(limit ? { limit } : {}),
		orderBy: { published_at: source === "faqs" ? "asc" : "desc" },
	} as never);
	return (entries ?? []) as unknown as { id: string; data: Record<string, any> }[];
}
