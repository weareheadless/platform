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
import { blake3 } from "@noble/hashes/blake3";
import { bytesToHex } from "@noble/hashes/utils";
import type { AssetEntry, DesignManifest, FrontManifest, FrontSource } from "./release.ts";
import { frontFingerprint, frontManifestFingerprintAssets, gunzip } from "./release.ts";
import { validateFrontReleaseManifest } from "./staged-assets.ts";

/**
 * The content contracts a front may read (front/src/kit/engine.ts). The engine serves them; a
 * front may not invent another. A front declares the contract it reads in its own package.json,
 * and that declaration travels into every build (`dist/content-contract.txt`): a build that does
 * not say which contract it reads is refused, so an artifact can never be stored under a contract
 * it was not built for. Which engine can run it is still decided per release by `openRelease`:
 * an engine lists the contracts it serves and is only paired with a front whose contract is
 * among them.
 */
export const FRONT_CONTRACTS = ["content-v1", "content-v2"] as const;
export type FrontContract = (typeof FRONT_CONTRACTS)[number];
export function isFrontContract(contract: string): contract is FrontContract {
	return (FRONT_CONTRACTS as readonly string[]).includes(contract);
}

/** Where a build carries its own declaration, written by front/astro.config.mjs. One line. */
const CONTRACT_DECLARATION = "content-contract.txt";

/**
 * Where a build declares the site standard it follows (package.json `siteStandard`, set to 1 by
 * the code-pages template). Until every live platform site serves a standard front (including
 * the sites whose migrated branch waits for the owner's press), only fronts declaring this
 * standard are held to the rule refusing CMS pages/theme/code reads. Flip
 * `SITE_STANDARD_REQUIRED` to true only when no live platform site runs a non-standard front.
 */
const SITE_STANDARD_DECLARATION = "site-standard.txt";
export const SITE_STANDARD_REQUIRED = false;
export const SITE_STANDARD_VERSION = 1;

/**
 * Markers only the development content reader carries. A stored front answers content from the
 * engine the composed Worker attaches; a build carrying these would hand review data to every
 * visitor of every site built on it.
 */
const DEVELOPMENT_ONLY = ["WH_DEV_FIXTURE_MARKER", "WH_DEV_PLATFORM_MARKER", "virtual:wh-dev-content"];

/**
 * SITE-STANDARD rules 1 and 2: a front's pages, design/theme and site-wide code are its own
 * source, never entries in the CMS. Packaging refuses a build whose module source asks the
 * content contract for one of those collections (`getEmDashEntry("pages", …)`, a direct
 * `entry`/`entries` call with `collection: "theme"`, and so on). The pattern names the call and
 * the collection, so incidental strings in page copy (a block field called "code") are not
 * mistaken for a read.
 *
 * Navigation is the site's code too (rule 2: menus live in `SITE_CONFIG.menus`), so a standard
 * front must not ask the `site` call for menus either — `menus: "all"` is a CMS menu read.
 */
export const FORBIDDEN_CMS_READS: readonly RegExp[] = [
	/\bgetEmDashEntry\s*\(\s*["'`](pages|theme|code)["'`]/g,
	/\bgetEmDashCollection\s*\(\s*["'`](pages|theme|code)["'`]/g,
	/\bv1\s*\(\s*["'`](?:entry|entries)["'`]\s*,\s*\{[^}]{0,240}\bcollection\s*:\s*["'`](pages|theme|code)["'`]/g,
	/\bcollection\s*:\s*["'`](pages|theme|code)["'`][^}]{0,240}\bfn\s*:\s*["'`](?:entry|entries)["'`]/g,
	/\bgetMenu(?:WithCacheHint)?\s*\(/g,
	/\bmenus\s*:\s*["'`]all["'`]/g,
	/\bv1\s*\(\s*["'`]site["'`][^}]{0,240}\bmenus\s*:\s*\[/g,
];

export function findForbiddenCmsReads(modules: Record<string, string>): { module: string; match: string }[] {
	const found: { module: string; match: string }[] = [];
	for (const [name, source] of Object.entries(modules)) {
		for (const pattern of FORBIDDEN_CMS_READS) {
			pattern.lastIndex = 0;
			let match: RegExpExecArray | null;
			while ((match = pattern.exec(source)) !== null) {
				found.push({ module: name, match: match[0].slice(0, 120) });
				if (found.length >= 20) return found;
			}
		}
	}
	return found;
}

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
	/**
	 * The contract the build reads, when the caller holds the build without a directory. A build
	 * directory always declares it itself (`dist/content-contract.txt`); against a directory this
	 * is only a check that may repeat the declaration, never a value that stands in for it.
	 */
	contract?: string;
	/**
	 * The site standard the build follows (package.json `siteStandard`, carried into
	 * `dist/site-standard.txt`). Against a directory the build declares it itself; without a
	 * directory the caller may state it. A front declaring standard 1 is refused if it reads page
	 * copy, design or code from the CMS.
	 */
	siteStandard?: number;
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

/** Base64 of bytes, the way a Buffer encodes them, without needing a Buffer in a Worker. */
function base64(bytes: Uint8Array): string {
	let text = "";
	for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	return btoa(text);
}

/**
 * The hash a static file is named and served by. Identical to `readAssets` in
 * packages/sites/scripts/build-store.mjs: blake3 over the base64 bytes followed by the extension
 * without its dot, first 32 hex characters. That script names a file by its bytes; this proves
 * the bytes still agree with the name. Replicated rather than imported: build-store.mjs loads the
 * Cloudflare client and synchronous fs at import, and this module must also run in a Worker.
 */
async function assetDigest(bytes: Uint8Array, extension: string): Promise<string> {
	// Pure-JS BLAKE3: Workers refuses hash-wasm with "Wasm code generation disallowed by embedder".
	// The digest is the same BLAKE3 readAssets in scripts/build-store.mjs computes over base64+ext.
	return bytesToHex(blake3(new TextEncoder().encode(base64(bytes) + extension))).slice(0, 32);
}

/**
 * The contract a build declares about itself. There is no default: a caller cannot state a
 * contract on a build's behalf, because a build that reads content-v2 must never be stored as one
 * that reads content-v1.
 */
async function readDeclaration(dist: string): Promise<string> {
	const { readFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const file = join(dist, CONTRACT_DECLARATION);
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch {
		throw new Error(`this build does not say which content contract it reads: ${file} is missing, so build front/ again (front/astro.config.mjs copies the declaration into every build)`);
	}
	const declared = (text.split(/\r?\n/)[0] ?? "").trim();
	if (!declared) throw new Error(`this build does not say which content contract it reads: ${file} is empty`);
	return declared;
}

/**
 * The site standard a build declares, if any. Older builds (before the code-pages template) carry
 * no declaration and return undefined so their owners can still publish while sites are migrated.
 */
async function readSiteStandardDeclaration(dist: string): Promise<number | undefined> {
	const { readFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const file = join(dist, SITE_STANDARD_DECLARATION);
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
		throw error;
	}
	const raw = (text.split(/\r?\n/)[0] ?? "").trim();
	const declared = Number(raw);
	if (!raw || !Number.isInteger(declared) || declared < 1) {
		throw new Error(`front build declares site standard ${JSON.stringify(raw)}, which is not a positive integer`);
	}
	return declared;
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

	const assets: Record<string, PackagedAsset> = {};
	for (const file of await walk(clientDir)) {
		const path = `/${relative(clientDir, file).split("\\").join("/")}`;
		if (!path.startsWith("/_front/") || NOT_ASSETS.has(path)) continue;
		const bytes = await readFile(file);
		const hash = await assetDigest(bytes, extname(file).slice(1));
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
		const info = JSON.parse(declared) as { name: string; tagline: string; demo?: unknown; bestFor?: string[]; ecommerce?: boolean; pages?: string[] };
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
			...(typeof info.demo === "string" && info.demo.startsWith("https://") ? { demo: info.demo } : {}),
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
	/* The build declares its own contract; a caller may only repeat it, never stand in for it.
	   With no build directory the caller has to state it, and still it must be one this platform
	   stores: there is no default, because a default is how a content-v2 build was once stored as
	   content-v1 and paired with an engine that could not serve it. */
	const declared = input.dist ? await readDeclaration(input.dist) : undefined;
	if (declared !== undefined && input.contract !== undefined && input.contract !== declared) {
		throw new Error(`front build declares content contract ${declared}, but the caller passed ${input.contract}: the build's own declaration is what it reads`);
	}
	const contract = declared ?? input.contract;
	if (contract === undefined) throw new Error("this build does not say which content contract it reads: package it from its build directory, whose content-contract.txt declares that");
	if (!isFrontContract(contract)) throw new Error(`front build reads content contract ${contract}, not a supported contract (${FRONT_CONTRACTS.join(", ")}): this platform stores only ${FRONT_CONTRACTS.join(" and ")} fronts`);

	const declaredStandard = input.dist ? await readSiteStandardDeclaration(input.dist) : undefined;
	if (declaredStandard !== undefined && input.siteStandard !== undefined && input.siteStandard !== declaredStandard) {
		throw new Error(`front build declares site standard ${declaredStandard}, but the caller passed ${input.siteStandard}: the build's own declaration is what it reads`);
	}
	const siteStandard = declaredStandard ?? input.siteStandard;
	if (siteStandard !== undefined && (!Number.isInteger(siteStandard) || siteStandard < 1)) {
		throw new Error(`front build site standard ${siteStandard} is not a positive integer`);
	}
	if (SITE_STANDARD_REQUIRED && siteStandard === undefined) {
		throw new Error(`this build does not declare a site standard: build front/ again (front/astro.config.mjs copies package.json's siteStandard into every build)`);
	}

	if (!input.modules || !input.assets) {
		if (!input.dist) throw new Error("packageFront has no build directory: pass front/dist, or the modules and assets read from one");
	}
	const built = input.modules && input.assets ? { modules: input.modules, assets: input.assets } : await readBuild(input.dist!);
	const { modules, assets } = built;

	for (const name of Object.keys(modules)) checkModuleName(name);
	if (!modules["front/entry.mjs"]) throw new Error("front build has no front/entry.mjs: build front/ first");

	const leaked = Object.entries(modules).flatMap(([name, source]) => DEVELOPMENT_ONLY.filter((needle) => source.includes(needle)).map((needle) => `${name}: ${needle}`));
	if (leaked.length > 0) throw new Error(`front build contains a development content reader (${leaked.slice(0, 5).join(", ")}): build front/ in a production environment, without WH_PLATFORM_CONTENT_URL`);

	// Only builds that declare the code-pages site standard (or once SITE_STANDARD_REQUIRED is
	// true, every build) are refused for CMS page/theme/code reads: sites that have not been
	// migrated yet still read those collections and must remain publishable.
	if ((siteStandard ?? 0) >= SITE_STANDARD_VERSION) {
		const cmsReads = findForbiddenCmsReads(modules);
		if (cmsReads.length > 0) {
			throw new Error(
				`front build reads page copy, design or code from the CMS (${cmsReads.slice(0, 5).map((hit) => `${hit.module}: ${hit.match}`).join(", ")}): page copy, theme and code are the front's source (SITE-STANDARD rules 1 and 2)`,
			);
		}
	}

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
		contract: contract,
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
	/**
	 * Rewrite current.json so new sites are created with this front. Off by default: storing an
	 * ordinary artifact changes no site and no fleet default. Promotion is a separate, explicit
	 * operation (`promote: true`) and fails closed unless current.json names an engine whose
	 * complete release in the store serves this front's contract, and this front's release is
	 * complete in the store.
	 */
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
	// Match gunzip: node:zlib is native in Workers, while the Compression Streams API is not.
	const { gzipSync } = await import("node:zlib");
	return new Uint8Array(gzipSync(text));
}

/**
 * Canonical JSON: keys sorted at every level, no whitespace. Two manifests that differ only inside
 * a nested design or asset entry must not compare equal; `JSON.stringify(value, keys)` takes a key
 * *filter*, not an order, so used that way every nested object collapsed to `{}`.
 */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
	if (value && typeof value === "object") {
		const object = value as Record<string, unknown>;
		const keys = Object.keys(object).filter((key) => object[key] !== undefined).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** A manifest without its timestamp, so two stores of one artifact compare equal despite createdAt. */
function manifestText(manifest: FrontManifest): string {
	const { createdAt: _createdAt, ...rest } = manifest;
	return canonical(rest);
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
 * Read current.json for a promotion. A promotion binds the front to the engine current.json names,
 * so a missing current.json or one naming no engine is refused rather than treated as "nothing to
 * be incompatible with": a complete pair needs both halves, and no named engine means no pair.
 */
async function readCurrentForPromotion(store: FrontObjectStore, version: string): Promise<{ current: Record<string, unknown>; engine: string }> {
	const bytes = await store.get("current.json");
	if (!bytes) {
		throw new Error(`front ${version} cannot be promoted: current.json is missing, so no engine is named and there is no complete engine+front pair to bind`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(decode(bytes));
	} catch {
		throw new Error(`front ${version} cannot be promoted: current.json is not valid JSON, so no engine is named`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`front ${version} cannot be promoted: current.json is not an object, so no engine is named`);
	}
	const current = parsed as Record<string, unknown>;
	if (typeof current.version !== "string" || current.version.trim() === "") {
		throw new Error(`front ${version} cannot be promoted: current.json names no engine version, so there is no complete engine+front pair to bind`);
	}
	return { current, engine: current.version };
}

/**
 * Refuse a promotion the engine in current.json could not serve, and refuse a partial engine store.
 * The store holds that engine's own manifest (`releases/<engine>/manifest.json`), which lists the
 * content contracts it serves, and its modules (`releases/<engine>/modules.json.gz`); a front whose
 * contract is not among them would be named for every new site and then fail to render, and a
 * manifest without modules is a release that was never stored whole. A missing manifest or module
 * object is a refusal too: nothing then records what the engine is or can do.
 */
async function checkEngineServes(store: FrontObjectStore, engine: string, contract: string, version: string): Promise<void> {
	const manifestBytes = await store.get(`releases/${engine}/manifest.json`);
	if (!manifestBytes) {
		throw new Error(`front ${version} cannot be promoted: current.json names engine ${engine}, which has no releases/${engine}/manifest.json, so nothing records the contracts it serves`);
	}
	let manifest: { version?: unknown; contracts?: unknown };
	try {
		manifest = JSON.parse(decode(manifestBytes)) as { version?: unknown; contracts?: unknown };
	} catch {
		throw new Error(`front ${version} cannot be promoted: releases/${engine}/manifest.json is not valid JSON`);
	}
	if (typeof manifest.version !== "string" || manifest.version !== engine) {
		throw new Error(`front ${version} cannot be promoted: releases/${engine}/manifest.json names engine ${JSON.stringify(manifest.version)}, not ${engine}: the stored engine release is incomplete or does not match its version`);
	}
	const contracts = Array.isArray(manifest.contracts) ? manifest.contracts.filter((item): item is string => typeof item === "string") : [];
	if (!contracts.includes(contract)) {
		throw new Error(`front ${version} reads ${contract}; engine ${engine} serves ${contracts.length > 0 ? contracts.join(", ") : "no content contract"}: refusing to make it the front new sites are created with`);
	}
	if (!(await store.get(`releases/${engine}/modules.json.gz`))) {
		throw new Error(`front ${version} cannot be promoted: engine ${engine} has no releases/${engine}/modules.json.gz: the stored engine release is incomplete`);
	}
}

/**
 * Prove the promoted front is complete in the store before current.json names it: both the manifest
 * and the modules exist, the manifest describes this version and contract, and the stored modules
 * still fingerprint to the version they are filed under. A partial or corrupted store is refused,
 * so current.json never points new sites at a front that cannot be served.
 */
async function checkFrontStored(store: FrontObjectStore, version: string, contract: string): Promise<void> {
	const manifestBytes = await store.get(`fronts/${version}/manifest.json`);
	if (!manifestBytes) throw new Error(`front ${version} cannot be promoted: fronts/${version}/manifest.json is missing from the store`);
	const modulesBytes = await store.get(`fronts/${version}/modules.json.gz`);
	if (!modulesBytes) throw new Error(`front ${version} cannot be promoted: fronts/${version}/modules.json.gz is missing from the store: the stored front is incomplete`);
	let manifest: FrontManifest;
	try {
		manifest = JSON.parse(decode(manifestBytes)) as FrontManifest;
	} catch {
		throw new Error(`front ${version} cannot be promoted: fronts/${version}/manifest.json is not valid JSON`);
	}
	if (manifest.version !== version) throw new Error(`front ${version} cannot be promoted: fronts/${version}/manifest.json names version ${JSON.stringify(manifest.version)}, not ${version}`);
	if (manifest.contract !== contract) throw new Error(`front ${version} cannot be promoted: its stored manifest declares ${JSON.stringify(manifest.contract)}, not ${contract}`);
	let modules: Record<string, string>;
	try {
		modules = JSON.parse(await gunzip(modulesBytes)) as Record<string, string>;
	} catch {
		throw new Error(`front ${version} cannot be promoted: fronts/${version}/modules.json.gz is not readable`);
	}
	const actual = await frontFingerprint(modules, frontManifestFingerprintAssets(manifest));
	if (actual !== version) throw new Error(`front ${version} cannot be promoted: its stored bytes do not match its version (${actual}): the stored front is incomplete or corrupted`);
}

/**
 * An asset's bytes, proven to be the ones its hash names. The hash is recomputed exactly as
 * scripts/build-store.mjs `readAssets` names the file; the same bytes are returned so the upload
 * cannot read the file again and get different content.
 */
async function verifiedAssetBytes(version: string, path: string, asset: PackagedAsset): Promise<Uint8Array> {
	const bytes = asset.bytes ?? (asset.file ? await readFileBytes(asset.file) : undefined);
	if (!bytes) throw new Error(`front ${version} asset ${path} has no bytes to store: package it from a build directory`);
	const { extname } = await import("node:path");
	const actual = await assetDigest(bytes, extname(asset.file ?? path).slice(1));
	if (actual !== asset.hash) throw new Error(`front ${version} asset ${path} (${asset.file ?? "supplied bytes"}) hashes to ${actual}, not the ${asset.hash} it is stored under: a site must never serve other bytes at that URL`);
	return bytes;
}

/**
 * Write a packaged front as `fronts/<version>/modules.json.gz` + `manifest.json`. Storing changes
 * no site and no fleet default unless `promote: true` is given explicitly; a front stored for one
 * site is never promoted. A promotion is refused unless current.json names an engine whose
 * complete release serves this front's contract and the stored front is itself complete. The same
 * bytes stored twice write nothing; different bytes under an existing version are refused. Nothing
 * is written before every refusal has had its say.
 */
export async function storeFront(store: FrontObjectStore, packaged: PackagedFront, options: StoreFrontOptions = {}): Promise<StoreFrontResult> {
	const { version } = packaged;
	/* Only an explicit boolean true promotes: an omitted, false or otherwise truthy option stores
	   an ordinary artifact, which never reads or writes current.json. */
	const promote = options.promote === true;
	if (promote && options.site) throw new Error(`front ${version} is stored for site ${options.site}: it never promotes current.json, which names the front new sites are created with`);

	/* The protected publish step compares an artifact's source revision with the change that was
	   approved. An artifact that names no revision can never be checked against it, so one stored
	   for a site, or promoted as the front new sites are created with, must say where it came from. */
	const source = mergeSource(packaged.manifest.source, options.provenance, version);
	if (options.site && !source) throw new Error(`front ${version} is stored for site ${options.site} without saying which revision it was built from: the protected publish step compares it with the change that was approved`);
	if (promote && !source) throw new Error(`front ${version} is promoted as the front new sites are created with without saying which revision it was built from: the protected publish step compares it with the change that was approved`);

	/* A promotion requires a complete, compatible engine+front pair. Read the named engine and check
	   its release before writing anything, so a refused promotion leaves the store untouched. */
	const promoted = promote ? await readCurrentForPromotion(store, version) : undefined;
	if (promoted) await checkEngineServes(store, promoted.engine, packaged.manifest.contract, version);

	const bodies = new Map<string, Uint8Array>();
	for (const [path, asset] of Object.entries(packaged.assets)) bodies.set(path, await verifiedAssetBytes(version, path, asset));

	const manifest: FrontManifest = { ...packaged.manifest, ...(source ? { source } : {}) };
	if (manifest.staged !== undefined) manifest.staged = validateFrontReleaseManifest(manifest.staged);
	const prefix = `fronts/${version}`;
	const modulesText = JSON.stringify(packaged.modules);

	const existingModules = await store.get(`${prefix}/modules.json.gz`);
	const existingManifest = await store.get(`${prefix}/manifest.json`);
	/* A half-written release is refused rather than completed: modules without a manifest would look
	   stored whole once a manifest is added, and a manifest without modules cannot serve anything. */
	if (existingModules && !existingManifest) throw new Error(`front ${version} has modules stored but no manifest: the stored release is half-written, so it is refused rather than completed`);
	if (!existingModules && existingManifest) throw new Error(`front ${version} has a manifest stored but no modules: the stored release is half-written, so it is refused rather than completed`);
	let stored = true;
	if (existingModules && existingManifest) {
		if ((await gunzip(existingModules)) !== modulesText) throw new Error(`front ${version} is already stored with different bytes: a stored front never changes`);
		if (manifestText(JSON.parse(decode(existingManifest)) as FrontManifest) !== manifestText(manifest)) throw new Error(`front ${version} is already stored with a different manifest: a stored front never changes`);
		stored = false;
	}
	if (stored) {
		/* Static files are stored by content hash and shared across fronts, so the same file is
		   written once for every front that carries it. This is the only place a build's bytes are
		   uploaded; a no-op store writes nothing at all. */
		for (const [path, asset] of Object.entries(packaged.assets)) {
			await store.put(`assets/${asset.hash}`, bodies.get(path)!, asset.contentType);
		}
		await store.put(`${prefix}/modules.json.gz`, await gzip(modulesText), "application/gzip");
		await store.put(`${prefix}/manifest.json`, JSON.stringify(manifest), "application/json");
	}

	if (promoted) {
		await checkFrontStored(store, version, packaged.manifest.contract);
		if (promoted.current.front !== version) {
			await store.put("current.json", JSON.stringify({ ...promoted.current, front: version }), "application/json");
		}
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
	if (!isFrontContract(manifest.contract)) throw new Error(`front ${manifest.version} reads contract ${manifest.contract}, not a supported contract (${FRONT_CONTRACTS.join(", ")})`);
	const source = manifest.source;
	if (!source) throw new Error(`front ${manifest.version} has no build provenance: an artifact must name the repository, commit and tree it came from`);
	for (const field of ["repo", "sha", "tree"] as const) {
		if (source[field] !== expected[field]) throw new Error(`front ${manifest.version} was built from ${field} ${source[field]}, not the approved ${expected[field]}`);
	}
	if (!modules["front/entry.mjs"]) throw new Error(`front ${manifest.version} has no front/entry.mjs`);
	for (const name of Object.keys(modules)) checkModuleName(name);
	let fingerprintAssets: Record<string, { hash?: string; id?: string }> = manifest.assets;
	if (manifest.staged !== undefined) {
		const staged = validateFrontReleaseManifest(manifest.staged);
		manifest.staged = staged;
		const oldPaths = new Set(Object.keys(manifest.assets ?? {}));
		const stagePaths = new Set(staged.entries.map((entry) => entry.path));
		for (const path of stagePaths) {
			if (oldPaths.has(path)) throw new Error(`front ${manifest.version} lists ${path} in both its front-asset-v1 map and its staged manifest`);
		}
		fingerprintAssets = frontManifestFingerprintAssets(manifest);
	}
	const actual = await frontFingerprint(modules, fingerprintAssets);
	if (actual !== manifest.version) throw new Error(`front ${manifest.version} does not match its bytes (${actual}): refusing to publish it`);
	return manifest.version;
}
