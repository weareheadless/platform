/**
 * A template release: one build of `site/`, stored once, uploaded to every site.
 *
 * Layout in the releases bucket (shell configuration, the same for every site):
 *   current.json                         { "version": "<version>" }
 *   releases/<version>/manifest.json     ReleaseManifest
 *   releases/<version>/modules.json.gz   { "<module path>": "<source>" }
 *   releases/<version>/empty.sql         the database after EmDash's migrations, before setup
 *   assets/<hash>                        static files, shared across releases by content hash
 */
export type AssetEntry = { hash: string; size: number; contentType: string };

export type ReleaseManifest = {
	version: string;
	createdAt: string;
	mainModule: string;
	compatibilityDate: string;
	compatibilityFlags: string[];
	crons: string[];
	/** Durable Object classes the Worker exports, as wrangler's `exports` field. */
	exports: Record<string, { type: string; storage?: string }>;
	/** The `_headers` file for static assets. */
	headers: string | null;
	assets: Record<string, AssetEntry>;
	/** False until the release step has stored empty.sql. */
	hasEmptyDb: boolean;
	/** The designs in this release (src/designs/<id>), with the recipe the AI follows. */
	designs?: Record<string, DesignManifest>;
};

export type DesignManifest = { name: string; tagline: string; bestFor: string[]; ecommerce: boolean; pages: string[]; recipe: string };

/** Read access to the releases bucket: an R2 binding on a Worker, the REST API in Node. */
export type ObjectStore = { get(key: string): Promise<Uint8Array | null> };

export const RELEASES_BUCKET = "wh-site-releases";

export function r2BindingStore(bucket: { get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> }): ObjectStore {
	return {
		async get(key) {
			const object = await bucket.get(key);
			return object ? new Uint8Array(await object.arrayBuffer()) : null;
		},
	};
}

export function r2RestStore(account: { accountId: string; apiToken: string }, bucket = RELEASES_BUCKET): ObjectStore {
	return {
		async get(key) {
			const response = await fetch(
				`https://api.cloudflare.com/client/v4/accounts/${account.accountId}/r2/buckets/${bucket}/objects/${key.split("/").map(encodeURIComponent).join("/")}`,
				{ headers: { authorization: `Bearer ${account.apiToken}` } },
			);
			if (response.status === 404) return null;
			if (!response.ok) throw new Error(`R2 get ${key} → ${response.status}`);
			return new Uint8Array(await response.arrayBuffer());
		},
	};
}

async function gunzip(bytes: Uint8Array): Promise<string> {
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
	return new Response(stream).text();
}

const decoder = new TextDecoder();

export type Release = {
	manifest: ReleaseManifest;
	modules(): Promise<Record<string, string>>;
	asset(hash: string): Promise<Uint8Array>;
	emptyDb(): Promise<string>;
};

export async function openRelease(store: ObjectStore, version?: string): Promise<Release> {
	const need = async (key: string) => {
		const bytes = await store.get(key);
		if (!bytes) throw new Error(`release object ${key} is missing`);
		return bytes;
	};
	const resolved = version ?? (JSON.parse(decoder.decode(await need("current.json"))) as { version: string }).version;
	const prefix = `releases/${resolved}/`;
	const manifest = JSON.parse(decoder.decode(await need(`${prefix}manifest.json`))) as ReleaseManifest;
	return {
		manifest,
		modules: async () => JSON.parse(await gunzip(await need(`${prefix}modules.json.gz`))) as Record<string, string>,
		asset: (hash) => need(`assets/${hash}`),
		emptyDb: async () => decoder.decode(await need(`${prefix}empty.sql`)),
	};
}
