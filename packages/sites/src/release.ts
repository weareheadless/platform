/**
 * What a site's Worker is made of, stored once and uploaded to every site. A site's Worker has
 * two parts, built and versioned apart:
 *
 * - the **engine** (`site/`): EmDash, the content manager, MCP, the platform's endpoints. An
 *   engine release is what the fleet update installs on every site.
 * - the **front** (`front/`): the owner's public site (designs, sections, layout). A front
 *   version is never rebuilt or replaced by an engine release; each site keeps the front it
 *   has (its Worker's FRONT_VERSION binding) until the owner chooses a newer one.
 *
 * They meet only through versioned contracts: an engine release lists the content contracts it
 * serves, a front names the one it reads, and they are only combined when they match.
 *
 * Layout in the releases bucket (shell configuration, the same for every site):
 *   current.json                         { "version": "<engine>", "front": "<front for new sites>" }
 *   releases/<version>/manifest.json     ReleaseManifest (engine; or a whole pre-split build)
 *   releases/<version>/modules.json.gz   { "<module path>": "<source>" }
 *   releases/<version>/empty.sql         the database after EmDash's migrations, before setup
 *   fronts/<front>/manifest.json         FrontManifest
 *   fronts/<front>/modules.json.gz       { "front/<module path>": "<source>" }
 *   assets/<hash>                        static files, shared across releases by content hash
 */
export type AssetEntry = { hash: string; size: number; contentType: string; contentEncoding?: string };

/**
 * The repository revision a front build came from. A stored front is an immutable artifact, so the
 * source it claims is part of it: the protected publish step compares these with the approved
 * change before the artifact may reach a site. Absent on fronts stored before provenance was kept.
 */
export type FrontSource = { repo: string; sha: string; tree: string };

export type ReleaseManifest = {
	version: string;
	createdAt: string;
	mainModule: string;
	compatibilityDate: string;
	compatibilityFlags: string[];
	crons: string[];
	/** Durable Object bindings (name → class), as wrangler's `durable_objects.bindings`. Absent on older releases. */
	durableObjects?: { name: string; class_name: string }[];
	/** Durable Object classes the Worker exports, as wrangler's `exports` field. */
	exports: Record<string, { type: string; storage?: string }>;
	/** The `_headers` file for static assets. */
	headers: string | null;
	assets: Record<string, AssetEntry>;
	/** False until the release step has stored empty.sql. */
	hasEmptyDb: boolean;
	/** An engine release: the content contracts it serves (e.g. "content-v1"). Absent on a pre-split build. */
	contracts?: string[];
	/** The designs a site can be built with. A pre-split build carries them; otherwise the front does. */
	designs?: Record<string, DesignManifest>;
	/** Set on a combined release: the front version it carries. */
	front?: string;
	/** The front release manifest when the front uses staged blobs. */
	staged?: import("./staged-assets.ts").FrontReleaseManifest;
};

export type FrontManifest = {
	version: string;
	createdAt: string;
	/** The content contract it reads, e.g. "content-v1". */
	contract: string;
	/** Its static files, all under /_front/, named by the front-asset-v1 scheme. */
	assets: Record<string, AssetEntry>;
	/** The staged front release manifest (docs/STAGED-ASSETS.md): explicit-scheme entries, where
	 *  blake3-raw entries are blobs served from the site's own R2 by the engine. */
	staged?: import("./staged-assets.ts").FrontReleaseManifest;
	designs: Record<string, DesignManifest>;
	/** The repository revision it was built from, when the build recorded one. */
	source?: FrontSource;
};

/** The entries a front's version fingerprint covers: the staged manifest when present (every
 *  entry, both schemes), otherwise the front-asset-v1 asset map. */
export function frontManifestFingerprintAssets(manifest: Pick<FrontManifest, "assets" | "staged">): Record<string, { hash?: string; id?: string }> {
	if (manifest.staged) {
		return Object.fromEntries(manifest.staged.entries.map((entry) => [entry.path, { hash: entry.id }]));
	}
	return manifest.assets ?? {};
}

export type DesignManifest = {
	name: string;
	tagline: string;
	demo?: string;
	bestFor: string[];
	ecommerce: boolean;
	pages: string[];
	/** How to fill this design for the business, written in advance (recipe.md). */
	recipe: string;
	/** Directions for one kind of business (directions/<kind>.md); the app picks one per site.
	 *  A direction may carry its own photo set (directions/<kind>.photos.json). */
	directions?: Record<string, { text: string; photos?: { credits: string; photos: { id: string; description: string; tags: string[]; raw: string; width: number; height: number; photographer: string }[] } }>;
	/** The design's own photo set (front/src/designs/<id>/photos.json), so a build needs no photo search. */
	photos?: { credits: string; photos: { id: string; description: string; tags: string[]; raw: string; width: number; height: number; photographer: string; dominantColor?: string }[] };
};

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

export async function gunzip(bytes: Uint8Array): Promise<string> {
	// Workers rejects the native DecompressionStream with a WebAssembly compile refusal;
	// node:zlib is natively supported with nodejs_compat and has no Wasm dependency.
	const { gunzipSync } = await import("node:zlib");
	return gunzipSync(bytes).toString("utf8");
}

const decoder = new TextDecoder();

/**
 * A front's version is the fingerprint of its bytes: every module's source and every asset's
 * content hash. So a stored front can be checked against its name before it reaches a site.
 */
export async function frontFingerprint(
	modules: Record<string, string>,
	assets: Record<string, { hash?: string; id?: string }>,
): Promise<string> {
	let text = "";
	for (const name of Object.keys(modules).sort()) text += `${name}\0${modules[name]}\0`;
	for (const path of Object.keys(assets).sort()) {
		const entry = assets[path]!;
		const id = entry.hash ?? entry.id;
		if (typeof id !== "string" || !id) throw new Error(`front fingerprint: asset ${path} has no content id`);
		text += `${path}\0${id}\0`;
	}
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

export type Release = {
	manifest: ReleaseManifest;
	modules(): Promise<Record<string, string>>;
	asset(hash: string): Promise<Uint8Array>;
	emptyDb(): Promise<string>;
};

export async function currentVersions(store: ObjectStore): Promise<{ version: string; front?: string }> {
	const bytes = await store.get("current.json");
	if (!bytes) throw new Error("current.json is missing");
	return JSON.parse(decoder.decode(bytes));
}

/**
 * Open an engine release combined with a front (the given one, else the front for new sites).
 * A pre-split build opens as it is. The front's bytes are checked against its version when its
 * modules are read: a front that does not match its name never reaches a site.
 */
export async function openRelease(store: ObjectStore, version?: string, frontVersion?: string): Promise<Release> {
	const need = async (key: string) => {
		const bytes = await store.get(key);
		if (!bytes) throw new Error(`release object ${key} is missing`);
		return bytes;
	};
	const current = version && frontVersion ? null : await currentVersions(store);
	const resolved = version ?? current!.version;
	const prefix = `releases/${resolved}/`;
	const engine = JSON.parse(decoder.decode(await need(`${prefix}manifest.json`))) as ReleaseManifest;
	const engineModules = async () => JSON.parse(await gunzip(await need(`${prefix}modules.json.gz`))) as Record<string, string>;
	const base = {
		asset: (hash: string) => need(`assets/${hash}`),
		emptyDb: async () => decoder.decode(await need(`${prefix}empty.sql`)),
	};
	if (!engine.contracts) {
		if (frontVersion) throw new Error(`release ${resolved} is a pre-split build: it cannot carry front ${frontVersion}`);
		return { manifest: engine, modules: engineModules, ...base };
	}

	const front = frontVersion ?? current?.front;
	if (!front) throw new Error(`release ${resolved} is an engine release and no front was given (current.json names none)`);
	const frontManifest = JSON.parse(decoder.decode(await need(`fronts/${front}/manifest.json`))) as FrontManifest;
	if (!engine.contracts.includes(frontManifest.contract)) {
		throw new Error(`front ${front} reads ${frontManifest.contract}; engine ${resolved} serves ${engine.contracts.join(", ")}`);
	}
	const manifest: ReleaseManifest = {
		...engine,
		assets: { ...engine.assets, ...frontManifest.assets },
		designs: frontManifest.designs,
		front,
		...(frontManifest.staged ? { staged: frontManifest.staged } : {}),
	};
	return {
		manifest,
		...base,
		async modules() {
			const [engineSource, frontSource] = await Promise.all([engineModules(), gunzip(await need(`fronts/${front}/modules.json.gz`))]);
			const frontModules = JSON.parse(frontSource) as Record<string, string>;
			const actual = await frontFingerprint(frontModules, frontManifestFingerprintAssets(frontManifest));
			if (actual !== front) throw new Error(`front ${front} does not match its bytes (${actual}); refusing to upload it`);
			return { ...engineSource, ...frontModules };
		},
	};
}
