/**
 * Read the installed front's staged release record from the site's own R2 bucket.
 * Mirrors compose/staged.mjs: the engine only serves blobs its installed manifest references.
 */

export const STAGED_RELEASE_PREFIX = "assets-releases/";
export const STAGED_BLOB_PREFIX = "assets/";
const BLAKE3_RAW_ID = /^[0-9a-f]{64}$/;

export type StagedServingEntry = {
	path: string;
	id: string;
	size: number;
	contentType: string;
	contentEncoding?: string;
};

export type StagedServingManifest = {
	version: string;
	byPath: Map<string, StagedServingEntry>;
	byId: Map<string, StagedServingEntry>;
};

type ReadableObject = { text(): Promise<string> } & Record<string, unknown>;

export type StagedEnvLike = {
	SITE_ID?: string;
	FRONT_VERSION?: string;
	MEDIA?: {
		get(key: string, options?: unknown): Promise<ReadableObject | null>;
	};
};

const cache = new Map<string, StagedServingManifest | null>();

export function clearStagedServingCache(): void {
	cache.clear();
}

export async function loadStagedServingManifest(env: StagedEnvLike | undefined | null): Promise<StagedServingManifest | null> {
	if (!env?.MEDIA || typeof env.FRONT_VERSION !== "string" || !env.FRONT_VERSION) return null;
	const version = env.FRONT_VERSION;
	const key = `${env.SITE_ID ?? ""}:${version}`;
	if (cache.has(key)) return cache.get(key) ?? null;
	let record: unknown;
	try {
		const object = await env.MEDIA.get(`${STAGED_RELEASE_PREFIX}${version}.json`);
		if (!object) {
			cache.set(key, null);
			return null;
		}
		record = JSON.parse(await object.text());
	} catch {
		return null;
	}
	if (!record || typeof record !== "object" || Array.isArray(record)) return null;
	const raw = record as Record<string, unknown>;
	if (typeof raw.version === "string" && raw.version !== version) return null;
	const manifestRaw = raw.manifest && typeof raw.manifest === "object" ? (raw.manifest as Record<string, unknown>) : raw;
	const rawEntries = Array.isArray(manifestRaw.entries) ? (manifestRaw.entries as unknown[]) : null;
	if (!rawEntries) return null;
	const byPath = new Map<string, StagedServingEntry>();
	const byId = new Map<string, StagedServingEntry>();
	for (const item of rawEntries) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const entry = item as Record<string, unknown>;
		if (entry.scheme !== "blake3-raw") continue;
		if (typeof entry.id !== "string" || !BLAKE3_RAW_ID.test(entry.id)) continue;
		if (typeof entry.path !== "string" || !entry.path.startsWith("/_front/")) continue;
		if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < 0) continue;
		if (typeof entry.contentType !== "string" || !entry.contentType) continue;
		const clean: StagedServingEntry = {
			path: entry.path,
			id: entry.id,
			size: entry.size,
			contentType: entry.contentType,
			...(typeof entry.contentEncoding === "string" && entry.contentEncoding ? { contentEncoding: entry.contentEncoding } : {}),
		};
		byPath.set(clean.path, clean);
		if (!byId.has(clean.id)) byId.set(clean.id, clean);
	}
	const manifest: StagedServingManifest = { version, byPath, byId };
	cache.set(key, manifest);
	return manifest;
}

/** Read a staged asset referenced by the installed release, as text (for front-routes.json). */
export async function readStagedAssetText(env: StagedEnvLike | undefined | null, path: string): Promise<string | null> {
	const manifest = await loadStagedServingManifest(env);
	const entry = manifest?.byPath.get(path);
	if (!entry || !env?.MEDIA) return null;
	try {
		const object = await env.MEDIA.get(`${STAGED_BLOB_PREFIX}${entry.id}`);
		return object ? await object.text() : null;
	} catch {
		return null;
	}
}
