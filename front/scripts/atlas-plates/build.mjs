#!/usr/bin/env node
/**
 * Dedicated local build for the Atlas plate image package.
 *
 * Plates are design assets (the pre-rendered still of a place), so the front ships them as
 * same-site front assets under /_front/, exactly like the world-v4 package, instead of
 * asking the site runtime to serve them from the media library.
 *
 * Reads one durable git-eligible versioned source tree read-only:
 *   front/vendor/atlas-plates/PIN.json        (set id, provenance, byte hashes)
 *   front/vendor/atlas-plates/<set>/plates/   (the avif/webp files the index references)
 * Emits:
 *   front/public/_front/atlas-plates/<set>/...  (same-site content-addressed package)
 *
 * The set id is the plate render's own content address and is already baked into
 * front/src/designs/atlas/lib/plate-index.json. It is kept verbatim rather than recomputed
 * from the vendored subset so every `files` path in the index stays valid; the PIN verifies
 * the set's own per-file hashes.
 *
 * No deploy, upload, commit, network or shared-platform edit. Deterministic: no timestamps
 * in the package.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONT = resolve(HERE, "../..");
const VENDOR = join(FRONT, "vendor/atlas-plates");
const PIN_PATH = join(VENDOR, "PIN.json");
const PUBLIC_ROOT = join(FRONT, "public/_front/atlas-plates");
const INDEX_PATH = join(FRONT, "src/designs/atlas/lib/plate-index.json");
const CHECK_ONLY = process.argv.includes("--check");
const ENSURE = process.argv.includes("--ensure");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function fail(message) {
	throw new Error(`[atlas-plates] ${message}`);
}

function isSafeRel(rel) {
	return typeof rel === "string" && rel.length > 0 && !rel.startsWith("/") && !rel.includes("\\") && rel.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function loadPin() {
	if (!existsSync(PIN_PATH)) fail("source pin missing: front/vendor/atlas-plates/PIN.json");
	let pin;
	try {
		pin = JSON.parse(readFileSync(PIN_PATH, "utf8"));
	} catch (error) {
		fail(`source pin is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
	}
	if (!pin || pin.schema !== "atlas-plates-source/1") fail("source pin has unsupported schema (expected atlas-plates-source/1)");
	if (!/^[0-9a-f]{8,64}$/.test(String(pin.version))) fail("source pin version must be lowercase hex");
	if (pin.set !== pin.version) fail("source pin set must equal version");
	if (!pin.files || typeof pin.files !== "object" || Array.isArray(pin.files) || Object.keys(pin.files).length === 0) fail("source pin lists no files");
	for (const rel of Object.keys(pin.files)) {
		if (!isSafeRel(rel)) fail(`source pin has unsafe path: ${rel}`);
		const entry = pin.files[rel];
		if (!entry || !Number.isInteger(entry.bytes) || entry.bytes < 0 || !/^[0-9a-f]{64}$/.test(String(entry.sha256))) fail(`source pin entry is invalid: ${rel}`);
	}
	const totals = pin.totals;
	if (!totals || totals.files !== Object.keys(pin.files).length || !Number.isInteger(totals.bytes)) fail("source pin totals do not match its file list");
	return pin;
}

const PIN = loadPin();
const SET = PIN.version;
const SOURCE_DIR = join(VENDOR, SET);
const SOURCE_ROOT_REPO = `front/vendor/atlas-plates/${SET}`;
const BASE = `/_front/atlas-plates/${SET}/`;

function walkFiles(dir, base = dir) {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === ".gitignore" || entry.name === ".") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, base));
		else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
	}
	return out.sort();
}

/**
 * The exact file set the front can reference: every path listed in plate-index.json.
 * Metadata-only plates (town fallbacks) contribute no bytes, and plate.json/manifest.json
 * are not read at runtime — every field the front uses is already in the bundled index.
 */
function referencedFiles() {
	let index;
	try {
		index = JSON.parse(readFileSync(INDEX_PATH, "utf8"));
	} catch (error) {
		fail(`plate index is not readable JSON (${error instanceof Error ? error.message : String(error)})`);
	}
	if (index.set !== SET || index.base !== BASE) fail(`plate index expects set ${index.set} at ${index.base}; this package is ${SET} at ${BASE}`);
	const refs = new Set();
	for (const entry of Object.values(index.plates)) {
		if (!entry || !entry.files) continue;
		for (const byWidth of Object.values(entry.files)) {
			for (const rel of Object.values(byWidth)) {
				if (!isSafeRel(rel)) fail(`plate index has an unsafe path: ${rel}`);
				refs.add(rel);
			}
		}
	}
	if (refs.size === 0) fail("plate index references no plate files");
	return [...refs].sort();
}

function buildPackageFiles() {
	const refs = referencedFiles();
	const pinKeys = Object.keys(PIN.files).sort();
	if (pinKeys.length !== refs.length) fail(`vendored files ${pinKeys.length} != referenced files ${refs.length}; the vendored set is out of step with the index`);
	for (let i = 0; i < refs.length; i += 1) if (refs[i] !== pinKeys[i]) fail(`vendored set does not match the index (${pinKeys[i] ?? "missing"} vs ${refs[i]})`);

	const onDisk = walkFiles(SOURCE_DIR).filter((rel) => rel !== "manifest.json");
	if (onDisk.length !== pinKeys.length) fail(`vendored tree has ${onDisk.length} files but the pin lists ${pinKeys.length}`);
	for (let i = 0; i < onDisk.length; i += 1) if (onDisk[i] !== pinKeys[i]) fail(`vendored tree has an unexpected file: ${onDisk[i]}`);

	const files = new Map();
	let rawBytes = 0;
	for (const rel of pinKeys) {
		const buf = readFileSync(join(SOURCE_DIR, rel));
		const entry = PIN.files[rel];
		if (buf.length !== entry.bytes) fail(`vendored file size mismatch: ${rel}`);
		if (sha256(buf) !== entry.sha256) fail(`vendored file hash mismatch: ${rel}`);
		files.set(rel, buf);
		rawBytes += buf.length;
	}
	if (rawBytes !== PIN.totals.bytes) fail(`vendored byte total ${rawBytes} != pin total ${PIN.totals.bytes}`);
	return files;
}

function makeManifest(files) {
	const entries = {};
	let rawBytes = 0;
	for (const rel of [...files.keys()].sort()) {
		const buf = files.get(rel);
		rawBytes += buf.length;
		entries[rel] = { bytes: buf.length, sha256: sha256(buf) };
	}
	return {
		schema: "atlas-plates-package/1",
		set: SET,
		base: BASE,
		sourceTree: {
			root: SOURCE_ROOT_REPO,
			pin: "front/vendor/atlas-plates/PIN.json",
			pinSha256: sha256(readFileSync(PIN_PATH)),
			version: SET,
		},
		excluded: ["plates/**/plate.json", "manifest.json"],
		totals: { files: files.size, rawBytes },
		files: entries,
	};
}

const manifestText = (pkg) => JSON.stringify(pkg, null, "\t") + "\n";

function verifyExisting() {
	const pkgDir = join(PUBLIC_ROOT, SET);
	const manifestPath = join(pkgDir, "manifest.json");
	if (!existsSync(manifestPath)) fail(`package ${SET} missing manifest; run build first`);
	if (existsSync(join(PUBLIC_ROOT, ".gitignore"))) fail("legacy public/_front/atlas-plates/.gitignore would be copied into the build artifact; rebuild to remove it");
	const files = buildPackageFiles();
	const expected = makeManifest(files);
	if (readFileSync(manifestPath, "utf8") !== manifestText(expected)) fail("manifest.json out of date");
	const onDisk = walkFiles(pkgDir).filter((rel) => rel !== "manifest.json");
	if (onDisk.length !== files.size) fail(`package file count ${onDisk.length} != ${files.size}`);
	for (const rel of onDisk) if (!files.has(rel)) fail(`package has an unexpected file: ${rel}`);
	for (const [rel, buf] of files) {
		const file = join(pkgDir, rel);
		if (!existsSync(file)) fail(`missing package file ${rel}`);
		if (sha256(readFileSync(file)) !== expected.files[rel].sha256) fail(`package file out of date: ${rel}`);
	}
	return { set: SET, base: BASE, files: files.size, rawBytes: expected.totals.rawBytes };
}

if (CHECK_ONLY && ENSURE) fail("--check and --ensure are mutually exclusive");

if (ENSURE) {
	try {
		const summary = verifyExisting();
		console.log(JSON.stringify({ ensure: "verified", ...summary }, null, 2));
		process.exit(0);
	} catch (error) {
		console.error(`[atlas-plates] existing package not current; rebuilding (${error instanceof Error ? error.message : String(error)})`);
	}
}

if (CHECK_ONLY) {
	const summary = verifyExisting();
	console.log(JSON.stringify({ check: "ok", ...summary }, null, 2));
	process.exit(0);
}

const files = buildPackageFiles();
const pkg = makeManifest(files);
const pkgDir = join(PUBLIC_ROOT, SET);

mkdirSync(pkgDir, { recursive: true });
for (const rel of walkFiles(pkgDir)) if (rel !== "manifest.json" && !files.has(rel)) rmSync(join(pkgDir, rel), { force: true });
for (const [rel, buf] of files) {
	const target = join(pkgDir, rel);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, buf);
}
writeFileSync(join(pkgDir, "manifest.json"), manifestText(pkg));
// Git ignores the generated tree via front/.gitignore; never leave a dotfile under public/
// that Astro would copy into the front artifact.
rmSync(join(PUBLIC_ROOT, ".gitignore"), { force: true });

// Clean generated set directories other than this one (only hex set ids, never anything else).
for (const entry of readdirSync(PUBLIC_ROOT, { withFileTypes: true })) {
	if (!entry.isDirectory() || entry.name === SET || !/^[0-9a-f]{8,64}$/.test(entry.name)) continue;
	rmSync(join(PUBLIC_ROOT, entry.name), { recursive: true, force: true });
}

console.log(JSON.stringify({ built: true, set: SET, base: BASE, files: files.size, rawBytes: pkg.totals.rawBytes, sourceRoot: SOURCE_ROOT_REPO }, null, 2));
