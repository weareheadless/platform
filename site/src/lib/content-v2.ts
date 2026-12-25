/**
 * Content contract v2: locale-aware, filtered, ordered, cursor-paginated reads plus published
 * translations. Version 1 (`wh-content-v1.ts`) is untouched; this is the second version beside
 * it, called in process by a front that declares `contentContract: "content-v2"`.
 *
 * A site's locales come from its published `site_settings` entry (site-locales.ts). An omitted
 * `locale` resolves to that site's `default_locale`, so a query never returns rows of mixed
 * locales. Every read is published-only and excludes trashed rows. `where` names only custom
 * fields declared `indexed: true`; `orderBy` names one of those or a system field.
 */
import { ContentRepository, EmDashValidationError, InvalidCursorError, SchemaError, SchemaRegistry } from "emdash";
import type { CollectionWithFields } from "emdash";
import type { Kysely } from "kysely";
import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode } from "kysely";
import { ColumnNode, ReferenceNode, SelectionNode } from "kysely";

import { getSiteLocales, resolveSiteLocale, type SiteLocales } from "./site-locales.ts";

export const MAX_LIMIT = 100;

/** A wrong call from the front: the route answers 400 with this message. */
export class ContentV2Error extends Error {
	status = 400;
	constructor(message: string) {
		super(message);
		this.name = "ContentV2Error";
	}
}

/** Equality, IN, or range condition for one indexed field. */
export type Condition =
	| string
	| number
	| boolean
	| null
	| (string | number | boolean)[]
	| { gt?: string | number; gte?: string | number; lt?: string | number; lte?: string | number };
export type Where = Record<string, Condition>;
export type Order = Record<string, "asc" | "desc">;

/** Restrict only ContentRepository's bare collection selectAll; all its other queries pass through. */
class ProjectColumns implements KyselyPlugin {
	constructor(private readonly table: string, private readonly columns: string[]) {}
	transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
		const node = args.node as any;
		if (node.kind !== "SelectQueryNode" || node.from?.froms?.length !== 1 || node.from.froms[0]?.table?.identifier?.name !== this.table) return args.node;
		if (node.selections?.length !== 1 || node.selections[0]?.selection.kind !== "SelectAllNode") return args.node;
		return {
			...node,
			selections: this.columns.map((column) =>
				SelectionNode.create(ReferenceNode.create(ColumnNode.create(column))),
			),
		} as RootOperationNode;
	}
	async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<any>> {
		return args.result;
	}
}

export type V2Entry<T = Record<string, unknown>> = {
	/** The row's database id (ULID): stable across the entry's translations. */
	id: string;
	slug: string;
	locale: string;
	/** Translation group id shared with every locale variant; the row's own id when ungrouped. */
	translationGroup: string;
	data: T;
};

export type EntriesResult<T = Record<string, unknown>> = {
	entries: V2Entry<T>[];
	nextCursor: string | null;
	hasMore: boolean;
	locale: string;
};

export type EntryResult<T = Record<string, unknown>> = {
	entry: V2Entry<T> | null;
	locale: string;
};

export type Translation = { id: string; locale: string; slug: string | null };

export type TranslationsResult = {
	translationGroup: string | null;
	translations: Translation[];
};

/** System sort names accepted by `orderBy` (snake_case and camelCase). */
const SYSTEM_ORDER: Record<string, string> = {
	published_at: "publishedAt",
	publishedAt: "publishedAt",
	created_at: "createdAt",
	createdAt: "createdAt",
	updated_at: "updatedAt",
	updatedAt: "updatedAt",
	slug: "slug",
	locale: "locale",
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function requestError(error: unknown): never {
	if (error instanceof ContentV2Error) throw error;
	if (error instanceof EmDashValidationError || error instanceof InvalidCursorError) {
		throw new ContentV2Error(error.message);
	}
	if (error instanceof SchemaError && (error.code === "COLLECTION_NOT_FOUND" || error.code === "INVALID_SLUG")) {
		throw new ContentV2Error(error.message);
	}
	const name = error instanceof Error ? error.name : "";
	if (name === "ContentCollectionNotFoundError") {
		throw new ContentV2Error(error instanceof Error ? error.message : String(error));
	}
	throw error;
}

function checkCollectionName(collection: unknown): asserts collection is string {
	if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) {
		throw new ContentV2Error("collection is required");
	}
}

function checkSlug(slug: unknown): asserts slug is string {
	if (typeof slug !== "string" || slug.trim() === "" || slug.length > 512) {
		throw new ContentV2Error("slug is required");
	}
}

async function collectionSchema(db: Kysely<unknown>, collection: string): Promise<CollectionWithFields> {
	try {
		checkCollectionName(collection);
		let info: CollectionWithFields | null;
		try {
			info = await new SchemaRegistry(db as never).getCollectionWithFields(collection);
		} catch (error) {
			if (error instanceof Error && error.name === "ContentCollectionNotFoundError") {
				throw new ContentV2Error(`unknown collection: ${collection}`);
			}
			const detail = error instanceof Error ? error : new Error(String(error));
			console.error("[content-v2] schema read failed", {
				collection,
				name: detail.name,
				message: detail.message,
				cause: detail.cause,
			});
			throw error;
		}
		if (!info) throw new ContentV2Error(`unknown collection: ${collection}`);
		return info;
	} catch (error) {
		return requestError(error);
	}
}

/** Convert the contract's where conditions to the repository's indexed field filters. */
function fieldFilters(where: Where | undefined, info: CollectionWithFields): Record<string, unknown> {
	const filters: Record<string, unknown> = {};
	if (where === undefined) return filters;
	if (!isRecord(where)) throw new ContentV2Error("where must be an object");
	const indexed = new Set((info.fields ?? []).filter((field) => field.indexed).map((field) => field.slug));
	for (const [field, condition] of Object.entries(where)) {
		if (!indexed.has(field)) {
			throw new ContentV2Error(`cannot filter "${info.slug}" by "${field}": unknown or not indexed`);
		}
		if (condition === null || typeof condition === "string" || typeof condition === "number" || typeof condition === "boolean") {
			filters[field] = condition;
			continue;
		}
		if (Array.isArray(condition)) {
			if (condition.length === 0 || condition.some((value) => typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) {
				throw new ContentV2Error(`filter values for "${field}" must be a non-empty array of scalars`);
			}
			filters[field] = { in: condition };
			continue;
		}
		if (isRecord(condition)) {
			const range: Record<string, unknown> = {};
			for (const [operator, value] of Object.entries(condition)) {
				if (!["gt", "gte", "lt", "lte"].includes(operator)) {
					throw new ContentV2Error(`filter operator "${operator}" for "${field}" must be gt, gte, lt or lte`);
				}
				if (value !== undefined) {
					if (typeof value !== "string" && typeof value !== "number") {
						throw new ContentV2Error(`filter bound "${operator}" for "${field}" must be a string or number`);
					}
					range[operator] = value;
				}
			}
			if (Object.keys(range).length === 0) throw new ContentV2Error(`range filter for "${field}" needs a bound`);
			filters[field] = range;
			continue;
		}
		throw new ContentV2Error(`invalid filter for "${field}"`);
	}
	return filters;
}

/** Validate and map the contract's `orderBy` to the repository's single-field order token. */
function orderSpec(orderBy: Order | undefined, info: CollectionWithFields): { field: string; direction: "asc" | "desc" } | undefined {
	if (orderBy === undefined) return undefined;
	if (!isRecord(orderBy)) throw new ContentV2Error("orderBy must be an object");
	const entries = Object.entries(orderBy);
	if (entries.length === 0) return undefined;
	if (entries.length > 1) throw new ContentV2Error("orderBy takes exactly one field");
	const [field, direction] = entries[0]!;
	if (direction !== "asc" && direction !== "desc") throw new ContentV2Error(`orderBy "${field}" must be "asc" or "desc"`);
	if (Object.hasOwn(SYSTEM_ORDER, field)) return { field: SYSTEM_ORDER[field]!, direction };
	const indexed = new Set((info.fields ?? []).filter((item) => item.indexed).map((item) => item.slug));
	if (!indexed.has(field)) throw new ContentV2Error(`cannot order "${info.slug}" by "${field}": unknown or not indexed`);
	return { field, direction };
}

function plainData<T = Record<string, unknown>>(data: unknown): T {
	return JSON.parse(JSON.stringify(data ?? {})) as T;
}

/** A withdrawn tombstone row (booleans arrive as 0/1 from D1, or true in fixtures). */
function isWithdrawnRow(row: { data?: Record<string, unknown> }): boolean {
	const value = row.data?.withdrawn;
	return value === true || value === 1 || value === "1";
}

function entryOf(row: { id: string; slug: string | null; locale: string | null; translationGroup: string | null; data: Record<string, unknown> }, fallbackLocale: string): V2Entry {
	return {
		id: row.id,
		slug: row.slug ?? row.id,
		locale: row.locale ?? fallbackLocale,
		translationGroup: row.translationGroup ?? row.id,
		data: plainData(row.data),
	};
}

/**
 * One page of published entries in one locale. `where` filters indexed fields (equality, an
 * array for IN, or gt/gte/lt/lte bounds); `orderBy` takes one indexed or system field; `cursor`
 * is the previous answer's `nextCursor`. A missing `limit` starts at the repository's 50-row page.
 */
export async function entries(
	db: Kysely<unknown>,
	args: {
		collection: string;
		locale?: string;
		where?: Where;
		orderBy?: Order;
		limit?: number;
		cursor?: string;
		offset?: number;
		fields?: string[];
	},
	site?: SiteLocales,
): Promise<EntriesResult> {
	try {
		const locales = site ?? (await getSiteLocales(db));
		const locale = resolveSiteLocale(locales, args.locale);
		checkCollectionName(args.collection);
		const info = await collectionSchema(db, args.collection);
		let requestedFields: string[] | undefined;
		if (args.fields !== undefined) {
			const declared = new Set((info.fields ?? []).map((field) => field.slug));
			if (!Array.isArray(args.fields) || args.fields.length === 0 || args.fields.length > 200 ||
				args.fields.some((field) => typeof field !== "string" || !declared.has(field)) ||
				new Set(args.fields).size !== args.fields.length) {
				throw new ContentV2Error("fields must be a non-empty array of unique declared field slugs (maximum 200)");
			}
			requestedFields = args.fields;
		}
		const filters = fieldFilters(args.where, info);
		// Withdrawn listings are tombstones: `entry` still resolves one so the site can answer
		// 410, but public lists and translations never include it. Collections without the
		// additive `withdrawn` field (every site before schema sync, and every other collection)
		// are unaffected, so their reads stay byte-identical.
		const hasWithdrawn = (info.fields ?? []).some((field) => field.slug === "withdrawn");
		if (hasWithdrawn) filters.withdrawn = false;
		const order = orderSpec(args.orderBy, info);
		if (args.limit !== undefined) {
			if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
				throw new ContentV2Error(`limit must be an integer from 1 to ${MAX_LIMIT}`);
			}
		}
		if (args.cursor !== undefined && typeof args.cursor !== "string") throw new ContentV2Error("cursor must be a string from a previous nextCursor");
		if (args.cursor !== undefined && args.offset !== undefined) throw new ContentV2Error("cursor and offset cannot be combined");
		if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) throw new ContentV2Error("offset must be a non-negative integer");

		let queryDb = db;
		if (requestedFields) {
			const table = `ec_${args.collection}`;
			const tables = await db.introspection.getTables();
			const columns = tables.find((item) => item.name === table)?.columns.map((column) => column.name);
			if (!columns) throw new ContentV2Error(`unknown collection: ${args.collection}`);
			const custom = new Set((info.fields ?? []).map((field) => field.slug));
			const keep = new Set(columns.filter((column) => !custom.has(column)));
			for (const field of requestedFields) keep.add(field); // EmDash maps a field slug directly to its column.
			if (order) keep.add(SYSTEM_ORDER[order.field] ?? order.field);
			for (const field of Object.keys(filters)) keep.add(field);
			queryDb = db.withPlugin(new ProjectColumns(table, [...keep]));
		}
		const repo = new ContentRepository(queryDb as never);
		const result = await repo.findMany(args.collection, {
			limit: args.limit,
			...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
			...(args.offset !== undefined ? { offset: args.offset } : {}),
			where: {
				status: "published",
				locale,
				...(Object.keys(filters).length > 0 ? { fieldFilters: filters as never } : {}),
			},
			...(order ? { orderBy: order } : {}),
		} as never);
		const mapped = result.items.map((row) => {
			const entry = entryOf(row as never, locale);
			if (requestedFields) {
				const data = Object.fromEntries(Object.entries(entry.data).filter(([field]) => requestedFields!.includes(field) || Object.hasOwn(filters, field) || field === order?.field));
				return { ...entry, data };
			}
			return entry;
		});
		const nextCursor = result.nextCursor ?? null;
		return { entries: mapped, nextCursor, hasMore: nextCursor !== null, locale };
	} catch (error) {
		return requestError(error);
	}
}

/** One published entry by slug in one locale; missing in that locale answers `entry: null`. */
export async function entry(db: Kysely<unknown>, args: { collection: string; slug: string; locale?: string }, site?: SiteLocales): Promise<EntryResult> {
	try {
		const locales = site ?? (await getSiteLocales(db));
		const locale = resolveSiteLocale(locales, args.locale);
		checkCollectionName(args.collection);
		checkSlug(args.slug);
		await collectionSchema(db, args.collection);
		const repo = new ContentRepository(db as never);
		const row = await repo.findBySlug(args.collection, args.slug, locale);
		if (!row || row.status !== "published") return { entry: null, locale };
		return { entry: entryOf(row as never, locale), locale };
	} catch (error) {
		return requestError(error);
	}
}

/**
 * Every published locale variant of the entry's translation group, sorted by locale. `id` is
 * the row id `entry` returned (a slug also resolves, so a caller can ask before reading one).
 * Draft and trashed variants are excluded.
 */
export async function translations(
	db: Kysely<unknown>,
	args: { collection: string; id: string },
	site?: SiteLocales,
): Promise<TranslationsResult> {
	try {
		const locales = site ?? (await getSiteLocales(db));
		checkCollectionName(args.collection);
		if (typeof args.id !== "string" || args.id.trim() === "") throw new ContentV2Error("id is required");
		await collectionSchema(db, args.collection);
		const repo = new ContentRepository(db as never);
		let source = await repo.findById(args.collection, args.id);
		if (source && (source.status !== "published" || isWithdrawnRow(source))) source = null;
		if (!source) {
			for (const locale of [locales.defaultLocale, ...locales.locales]) {
				const found = await repo.findBySlug(args.collection, args.id, locale);
				if (found?.status === "published" && !isWithdrawnRow(found)) {
					source = found;
					break;
				}
			}
		}
		if (!source) return { translationGroup: null, translations: [] };
		const group = source.translationGroup || source.id;
		const translationRows = await repo.findTranslations(args.collection, group);
		const translations = translationRows
			.filter((row) => row.status === "published" && !isWithdrawnRow(row))
			.map((row) => ({ id: row.id, locale: row.locale ?? locales.defaultLocale, slug: row.slug }))
			.sort((a, b) => (a.locale < b.locale ? -1 : a.locale > b.locale ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		return { translationGroup: group, translations };
	} catch (error) {
		return requestError(error);
	}
}
