/**
 * A front build as an immutable artifact: packaged from a build directory, validated against the
 * source revision it claims to come from, and stored without touching any site.
 *
 * Nothing here reaches the network. `packageFront` reads a build directory, `storeFront` writes
 * the two objects a front is made of into any object store, and `validateFrontArtifact` decides
 * whether an artifact is the approved one. The protected publish step calls the last of those
 * before an artifact is allowed to reach a site; the build workflow calls the first two.
 *
 * A stored front is named by the fingerprint of its bytes (release.ts), so an existing
 * `fronts/<version>/` is never rewritten with different content: a mismatch is corruption, not a
 * new release.
 */
import type { AssetEntry, DesignManifest, FrontManifest, FrontSource } from "./release.ts";
import { frontFingerprint, gunzip } from "./release.ts";

/** The content contract a front reads (front/src/kit/engine.ts). The engine serves it; a front may not invent another. */
export const FRONT_CONTRACT = "content-v1";

/**
 * Markers only the development content reader carries. A stored front answers content from the
 * engine the composed Worker attaches; a build carrying these would hand review data to every
 * visitor of every site built on it.
 */
const DEVELOPMENT_ONLY = ["WH_DEV_FIXTURE_MARKER", "virtual:wh-review-content"];

/** A static file as a front is stored: its content hash, and the file it was read from when it came from a build. */
export type PackagedAsset = AssetEntry & { file?: string; bytes?: Uint8Array };

export type PackagedFront = {
	version: string;
	modules: Record<string, string>;
	assets: Record<string, PackagedAsset>;
	designs: Record<string, DesignManifest>;
	manifest: FrontManifest;
};

export type PackageFrontInput = {
	/** The build directory (front/dist): its `server/` modules and `client/` static files are read. */
	dist?: string;
	/** Where the designs live (front/src/designs). Designs are source, not build output. */
	designsDir?: string;
	/** Module source by `front/…` name, when the caller already holds it instead of a directory. */
	modules?: Record<string, string>;
	/** Static files by URL path, when the caller already holds them instead of a directory. */
	assets?: Record<string, PackagedAsset>;
	/** The designs by name, when the caller already holds them. */
	designs?: Record<string, DesignManifest>;
	/** The repository revision the build came from, recorded in the manifest. */
	source?: FrontSource;
	/** The contract the build reads. Only `content-v1` is stored. */
	contract?: string;
};

const ASSET_TYPES: Record<string, string> = { ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain", ".xml": "application/xml", ".wasm": "application/wasm" };

const NOT_ASSETS = new Set(["/_headers", "/_redirects", "/.assetsignore"]);

/**
 * A module is merged into one module map with the engine's, so its name is a relative path inside
 * `front/`: no absolute path, nothing that climbs out, and never an engine module name.
 */
function checkModuleName(name: string): void {
	if (name.startsWith("/") || name.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(name)) {
		throw new Error(`front build module ${name} is an absolute path: a module is named relative to front/`);
	}
	if (name.split(/[\\/]/).includes("..")) {
		throw new Error(`front build module ${name} escapes the build directory`);
	}
	if (!name.startsWith("front/")) {
		throw new Error(`front build module ${name} is not under front/: a front may not supply engine modules`);
	}
}

/**
 * An asset is served by URL path under the front's own prefix (`/_front/`), so it can never shadow
 * the engine's static files. A filesystem path arrived from the wrong place.
 */
function checkAssetPath(path: string): void {
	if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
		throw new Error(`front build asset ${path} is an absolute path: an asset is named by URL path under /_front/`);
	}
	if (path.split(/[\\/]/).includes("..")) {
		throw new Error(`front build asset ${path} escapes /_front/`);
	}
	if (!path.startsWith("/_front/")) {
		throw new Error(`front build asset ${path} is not under /_front/`);
	}
}

/** Two spellings of one URL path are one asset: storing both would overwrite one with the other. */
function normaliseAssetPath(path: string): string {
	return `/${path.split("/").filter((part) => part !== "" && part !== ".").join("/")}`;
}

function plainAssets(assets: Record<string, PackagedAsset>): Record<string, AssetEntry> {
	return Object.fromEntries(Object.entries(assets).map(([path, { file: _file, bytes: _bytes, ...entry }]) => [path, entry]));
}

async function readBuild(dist: string): Promise<{ modules: Record<string, string>; assets: Record<string, PackagedAsset> }> {
	const { readdir, readFile, stat } = await import("node:fs/promises");
	const { extname, join, relative } = await import("node:path");
	const walk = async (dir: string): Promise<string[]> => {
		const names = await readdir(dir);
		const files: string[] = [];
		for (const name of names) {
			const path = join(dir, name);
			if ((await stat(path)).isDirectory()) files.push(...(await walk(path)));
			else files.push(path);
		}
		return files;
	};

	const serverDir = join(dist, "server");
	const clientDir = join(dist, "client");
	const built = Object.fromEntries(
		(await walk(serverDir))
			.filter((file) => file.endsWith(".mjs") || file.endsWith(".js"))
			.map((file) => [`front/${relative(serverDir, file).split("\\").join("/")}`, file]),
	);
	const sources = Object.fromEntries(await Promise.all(Object.entries(built).map(async ([name, file]) => [name, await readFile(file, "utf8")] as const)));

	const { createBLAKE3 } = await import("hash-wasm");
	const blake3 = await createBLAKE3();
	const assets: Record<string, PackagedAsset> = {};
	for (const file of await walk(clientDir)) {
		const path = `/${relative(clientDir, file).split("\\").join("/")}`;
		if (!path.startsWith("/_front/") || NOT_ASSETS.has(path)) continue;
		const bytes = await readFile(file);
		const hash = blake3.init().update(bytes.toString("base64")).update(extname(file).slice(1)).digest("hex").slice(0, 32);
		assets[path] = { hash, size: bytes.length, contentType: ASSET_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", file };
	}
	return { modules: sources, assets };
}

/** The designs a front renders, and the recipe the AI follows for each (front/src/designs). */
export async function readDesigns(dir: string): Promise<Record<string, DesignManifest>> {
	const { readdir, readFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const read = async (path: string) => {
		try {
			return await readFile(path, "utf8");
		} catch {
			return null;
		}
	};
	const designs: Record<string, DesignManifest> = {};
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
		const root = join(dir, entry.name);
		const declared = await read(join(root, "design.json"));
		if (!declared) continue;
		const info = JSON.parse(declared) as { name: string; tagline: string; bestFor?: string[]; ecommerce?: boolean; pages?: string[] };
		const recipe = (await read(join(root, "recipe.md"))) ?? "";
		const directions: NonNullable<DesignManifest["directions"]> = {};
		for (const file of (await readdir(join(root, "directions")).catch(() => [] as string[])).filter((name) => name.endsWith(".md"))) {
			const kind = file.slice(0, -3);
			const photos = await read(join(root, "directions", `${kind}.photos.json`));
			directions[kind] = { text: (await read(join(root, "directions", file))) ?? "", ...(photos ? { photos: JSON.parse(photos) } : {}) };
		}
		const photos = await read(join(root, "photos.json"));
		designs[entry.name] = {
			name: info.name,
			tagline: info.tagline,
			bestFor: info.bestFor ?? [],
			ecommerce: Boolean(info.ecommerce),
			pages: info.pages ?? [],
			recipe,
			...(Object.keys(directions).length > 0 ? { directions } : {}),
			...(photos ? { photos: JSON.parse(photos) } : {}),
		};
	}
	return designs;
}

/**
 * Read a build and prove it is a front this platform may store, before anything is written. Every
 * refusal names the file it is about, because the caller is a build log, not a debugger.
 */
export async function packageFront(input: PackageFrontInput): Promise<PackagedFront> {
	const contract = input.contract ?? FRONT_CONTRACT;
	if (contract !== FRONT_CONTRACT) throw new Error(`front build reads contract ${contract}, not ${FRONT_CONTRACT}: this platform stores only ${FRONT_CONTRACT} fronts`);

	if (!input.modules || !input.assets) {
		if (!input.dist) throw new Error("packageFront has no build directory: pass front/dist, or the modules and assets read from one");
	}
	const built = input.modules && input.assets ? { modules: input.modules, assets: input.assets } : await readBuild(input.dist!);
	const { modules, assets } = built;

	for (const name of Object.keys(modules)) checkModuleName(name);
	if (!modules["front/entry.mjs"]) throw new Error("front build has no front/entry.mjs: build front/ first");

	const leaked = Object.entries(modules).flatMap(([name, source]) => DEVELOPMENT_ONLY.filter((needle) => source.includes(needle)).map((needle) => `${name}: ${needle}`));
	if (leaked.length > 0) throw new Error(`front build contains a development content reader (${leaked.slice(0, 5).join(", ")}): build front/ in a production environment, without WH_REVIEW_SNAPSHOT`);

	const seen = new Map<string, string>();
	for (const path of Object.keys(assets)) {
		checkAssetPath(path);
		const normalised = normaliseAssetPath(path);
		const other = seen.get(normalised);
		if (other !== undefined && other !== path) throw new Error(`front build asset ${path} collides with ${other} after normalisation`);
		seen.set(normalised, path);
	}

	const designs = input.designs ?? (input.designsDir ? await readDesigns(input.designsDir) : {});
	const version = await frontFingerprint(modules, assets);
	const manifest: FrontManifest = {
		version,
		createdAt: new Date().toISOString(),
		contract: FRONT_CONTRACT,
		assets: plainAssets(assets),
		designs,
		...(input.source ? { source: input.source } : {}),
	};
	return { version, modules, assets, designs, manifest };
}

/** The releases bucket as a front store: what `r2RestStore` reads and what the release scripts write. */
export type FrontObjectStore = {
	get(key: string): Promise<Uint8Array | null>;
	put(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
};

export type StoreFrontOptions = {
	/** Rewrite current.json so new sites are created with this front. Off by default: storing changes no site. */
	promote?: boolean;
	/** Store this front for one site only. Such a store never promotes and never writes current.json. */
	site?: string;
	/** The repository revision it was built from, recorded in the stored manifest. */
	provenance?: FrontSource;
};

export type StoreFrontResult = { version: string; stored: boolean; promoted: boolean; site?: string };

function decode(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

/** A build's static file, read at store time so the bytes never travel through the package. */
async function readFileBytes(path: string): Promise<Uint8Array> {
	const { readFile } = await import("node:fs/promises");
	return new Uint8Array(await readFile(path));
}

async function gzip(text: string): Promise<Uint8Array> {
	const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Manifest fields in a fixed order, so two stores of one artifact compare equal despite createdAt. */
function manifestText(manifest: FrontManifest): string {
	const { createdAt: _createdAt, ...rest } = manifest;
	return JSON.stringify(rest, Object.keys(rest).sort());
}

function mergeSource(stored: FrontSource | undefined, provenance: FrontSource | undefined, version: string): FrontSource | undefined {
	if (!stored) return provenance;
	if (!provenance) return stored;
	for (const field of ["repo", "sha", "tree"] as const) {
		if (stored[field] !== provenance[field]) throw new Error(`front ${version} was built from ${field} ${stored[field]}, not ${provenance[field]}: refusing to store it under a provenance it does not have`);
	}
	return stored;
}

/**
 * Write a packaged front as `fronts/<version>/modules.json.gz` + `manifest.json`. Storing changes
 * no site unless `promote` is set; a front stored for one site is never promoted. The same bytes
 * stored twice write nothing; different bytes under an existing version are refused.
 */
export async function storeFront(store: FrontObjectStore, packaged: PackagedFront, options: StoreFrontOptions = {}): Promise<StoreFrontResult> {
	const { version } = packaged;
	const promote = options.promote === true;
	if (promote && options.site) throw new Error(`front ${version} is stored for site ${options.site}: it never promotes current.json, which names the front new sites are created with`);

	const source = mergeSource(packaged.manifest.source, options.provenance, version);
	const manifest: FrontManifest = { ...packaged.manifest, ...(source ? { source } : {}) };
	const prefix = `fronts/${version}`;
	const modulesText = JSON.stringify(packaged.modules);

	const existingModules = await store.get(`${prefix}/modules.json.gz`);
	let stored = true;
	if (existingModules) {
		if ((await gunzip(existingModules)) !== modulesText) {
			throw new Error(`front ${version} is already stored with different bytes: a stored front never changes`);
		}
		const existingManifest = await store.get(`${prefix}/manifest.json`);
		if (existingManifest) {
			if (manifestText(JSON.parse(decode(existingManifest)) as FrontManifest) !== manifestText(manifest)) {
				throw new Error(`front ${version} is already stored with a different manifest: a stored front never changes`);
			}
			stored = false;
		}
	}
	if (stored) {
		/* Static files are stored by content hash and shared across fronts, so the same file is
		   written once for every front that carries it. This is the only place a build's bytes are
		   uploaded; a no-op store writes nothing at all. */
		for (const [path, asset] of Object.entries(packaged.assets)) {
			const bytes = asset.bytes ?? (asset.file ? await readFileBytes(asset.file) : null);
			if (!bytes) throw new Error(`front ${version} asset ${path} has no bytes to store: package it from a build directory`);
			await store.put(`assets/${asset.hash}`, bytes, asset.contentType);
		}
		await store.put(`${prefix}/modules.json.gz`, await gzip(modulesText), "application/gzip");
		await store.put(`${prefix}/manifest.json`, JSON.stringify(manifest), "application/json");
	}

	if (promote) {
		const current = await store.get("current.json");
		const versions = current ? (JSON.parse(decode(current)) as Record<string, unknown>) : {};
		if (versions.front !== version) await store.put("current.json", JSON.stringify({ ...versions, front: version }), "application/json");
	}
	return { version, stored, promoted: promote, ...(options.site ? { site: options.site } : {}) };
}

export type FrontArtifact = { manifest: FrontManifest; modules: Record<string, string> };

/**
 * Prove a stored artifact is the one that was approved: built from this repository at this commit
 * and tree, reading the contract this engine serves, carrying only front modules, and named by the
 * fingerprint of its bytes. Network-free, so the protected publish step can call it.
 */
export async function validateFrontArtifact(artifact: FrontArtifact, expected: FrontSource): Promise<string> {
	const { manifest, modules } = artifact;
	if (manifest.contract !== FRONT_CONTRACT) throw new Error(`front ${manifest.version} reads contract ${manifest.contract}, not ${FRONT_CONTRACT}`);
	const source = manifest.source;
	if (!source) throw new Error(`front ${manifest.version} has no build provenance: an artifact must name the repository, commit and tree it came from`);
	for (const field of ["repo", "sha", "tree"] as const) {
		if (source[field] !== expected[field]) throw new Error(`front ${manifest.version} was built from ${field} ${source[field]}, not the approved ${expected[field]}`);
	}
	if (!modules["front/entry.mjs"]) throw new Error(`front ${manifest.version} has no front/entry.mjs`);
	for (const name of Object.keys(modules)) checkModuleName(name);
	const actual = await frontFingerprint(modules, manifest.assets);
	if (actual !== manifest.version) throw new Error(`front ${manifest.version} does not match its bytes (${actual}): refusing to publish it`);
	return manifest.version;
}
