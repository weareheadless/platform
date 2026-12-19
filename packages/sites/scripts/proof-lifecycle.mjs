#!/usr/bin/env node
/**
 * Disposable hosted lifecycle proof: A → B → engine update retaining B → rollback to A.
 *
 *   node packages/sites/scripts/proof-lifecycle.mjs --site proof-lifecycle-<date> \
 *        --engine-a <12hex> --front-a <12hex> --engine-b <12hex> --front-b <12hex> \
 *        [--engine-c <12hex>] [--control-site proof-<name>-control | --no-control] \
 *        [--plan|--dry-run] [--keep] [--out <dir>] [--title "<title>"]
 *
 * What this does, in order, printing the plan first:
 *   1. Captures the fleet default current.json digest/version (read-only) and requires it
 *      byte-for-byte unchanged after every operation. This script never writes current.json.
 *   2. Preflights the pinned versions (read-only): every engine/front pair the lifecycle uses
 *      must be stored complete and compatible, --engine-a must have empty.sql, and neither
 *      proof site may already exist. Refusals happen before any Cloudflare write.
 *   3. Creates the disposable site and a control disposable site with engine-a + front-a
 *      through `createSite` (the same path as create-site.mjs / proof-parity.mjs).
 *   4. Seeds standard CMS data and media sentinels through each site's own authenticated API: a
 *      published product with a fixed text token and an uploaded fixed PNG. Records ids and
 *      SHA-256 digests. Pages, theme and menus are code in the standard front template.
 *   5. Verifies baseline A live headers (x-wh-engine=engine-a, x-wh-front=front-a), live page
 *      and media output, sentinels, the control site and fleet defaults.
 *   6. Releases change B by installing front-b on the test site with the engine it already
 *      runs (install-front.mjs), leaving the control site alone. Verifies live B + sentinels.
 *   7. Seeds B-time data/media sentinel on the test site while B is live.
 *   8. Performs the engine update to engine-b retaining front-b (`uploadSiteScript` with the
 *      site's own front, then additive `syncSiteSchema` — the same primitives update-sites.mjs
 *      uses, without reading current.json). Verifies live engine-b/front-b, A+B sentinels,
 *      control and defaults, and that B's public pages are byte-identical.
 *   9. Rolls back to A: first installs front-a on engine-b (the front rollback mechanism used
 *      by the publish workflow), then moves the engine back to engine-a retaining front-a.
 *      Verifies baseline A output and that both A's and B's data/media are preserved.
 *      Semantics: a front rollback changes public rendering code only. CMS entries in D1 and
 *      uploaded media in R2 written under B remain and stay readable/rendered; there is no
 *      CMS data rollback in this path.
 *  10. If --engine-c is given, performs one more engine update to engine-c retaining front-a
 *      and verifies A's live output and sentinels survive it.
 *  11. Deletes every attempted fixture (unless --keep) with delete-sites.mjs and verifies the
 *      Worker, D1 database and R2 bucket are gone; then checks defaults again and prints one
 *      JSON summary line with stage timings/results/digests.
 *
 * `--plan` / `--dry-run` validates arguments only, prints the ordered plan and environment
 * variable names, and makes zero network/Cloudflare calls and zero file writes. Secrets are
 * never printed, in plan or live mode.
 *
 * Safety gates:
 *   - The site id, derived/explicit control site id and cleanup targets must match `proof-*`
 *     and the platform SITE_ID. Anything else (including customer ids) is refused.
 *   - --front-a, --front-b, --engine-a and --engine-b are all required 12-hex version pins.
 *     Same-front/same-engine pins are refused. The script never falls back to current.json.
 *   - Missing/incomplete/incompatible stored pins are refused before any Cloudflare write.
 *   - All children have explicit timeouts; every fetch has an AbortSignal timeout.
 *
 * The pinned versions must already exist complete in the releases bucket (built/stored by
 * release.mjs / release-front.mjs). This harness never builds, stores, promotes or mutates
 * fleet defaults; it only stages them on disposable sites.
 *
 * Environment (names only, never values):
 *   CLOUDFLARE_ACCOUNT_ID            required
 *   CLOUDFLARE_API_TOKEN             required (or CLOUDFLARE_SITES_TOKEN)
 *   CLOUDFLARE_SITES_TOKEN           optional alternative to CLOUDFLARE_API_TOKEN
 *   PLATFORM_SIGNING_KEY_FILE        live only; default /home/admin/.platform-site-signing-key.json
 *   LIFECYCLE_OUT_ROOT               optional; default /home/admin/.cache/opencode-tmp/lifecycle
 *   CLOUDFLARE_* are read live only, after --plan has already exited.
 * Output defaults to $LIFECYCLE_OUT_ROOT/<site>.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), "../../..");
const isMain = (() => {
	try {
		return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
	} catch {
		return false;
	}
})();

/* `provision.ts` uses TypeScript parameter properties, which Node's strip-only mode refuses.
   Re-exec once with the transform so this is still `node proof-lifecycle.mjs` for the caller.
   Importing this module from a test never re-execs. */
if (isMain && !process.execArgv.includes("--experimental-transform-types")) {
	const child = spawnSync(process.execPath, ["--experimental-transform-types", SELF, ...process.argv.slice(2)], {
		stdio: "inherit",
		env: process.env,
	});
	if (child.error) {
		console.error(`proof-lifecycle: could not start child: ${child.error.message}`);
		process.exit(1);
	}
	process.exit(child.status ?? 1);
}

export const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
export const PROOF_SITE = /^proof-[a-z0-9][a-z0-9-]{1,40}$/;
export const VERSION_PIN = /^[0-9a-f]{12}$/;
const DEFAULT_SIGNING_KEY = "/home/admin/.platform-site-signing-key.json";
const DEFAULT_OUT_ROOT = "/home/admin/.cache/opencode-tmp/lifecycle";
const DELETE_TIMEOUT_MS = 300_000;
const FETCH_TIMEOUT_MS = 60_000;
const SERVE_TIMEOUT_MS = 180_000;
const SITE_API_TIMEOUT_MS = 60_000;

/* A 4×4 blue PNG, fixed, so media bytes and digest are deterministic. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mOQ9bsBRwzEcQABghQxms8s8AAAAABJRU5ErkJggg==", "base64");

export const USAGE = `usage: node packages/sites/scripts/proof-lifecycle.mjs --site proof-<name> \\
       --engine-a <12hex> --front-a <12hex> --engine-b <12hex> --front-b <12hex> \\
       [--engine-c <12hex>] [--control-site proof-<name>-control | --no-control] \\
       [--plan|--dry-run] [--keep] [--out <dir>] [--title "<title>"]

Runs a disposable hosted lifecycle proof (never a customer site and never current.json):
  A (engine-a + front-a) -> front-b -> engine-b retaining front-b -> rollback to A.
--plan/--dry-run validates arguments only, prints the ordered plan and env names, and makes
zero network/Cloudflare calls and zero file writes.`;

export const ENV_VAR_NAMES = [
	{ name: "CLOUDFLARE_ACCOUNT_ID", note: "required" },
	{ name: "CLOUDFLARE_API_TOKEN", note: "required, or CLOUDFLARE_SITES_TOKEN" },
	{ name: "CLOUDFLARE_SITES_TOKEN", note: "optional alternative to CLOUDFLARE_API_TOKEN" },
	{ name: "PLATFORM_SIGNING_KEY_FILE", note: `live only; optional, default ${DEFAULT_SIGNING_KEY}` },
	{ name: "LIFECYCLE_OUT_ROOT", note: `optional, default ${DEFAULT_OUT_ROOT}` },
];

export class LifecycleRefusal extends Error {
	constructor(message) {
		super(message);
		this.name = "LifecycleRefusal";
	}
}

export class DefaultsChangedError extends Error {
	constructor(before, after, message) {
		super(message);
		this.name = "DefaultsChangedError";
		this.before = before;
		this.after = after;
	}
}

const refuse = (message) => {
	throw new LifecycleRefusal(message);
};

/** Refuses anything that is not an obviously disposable proof-* site id. */
export function assertProofSite(siteId, role = "site") {
	if (typeof siteId !== "string" || !PROOF_SITE.test(siteId) || !SITE_ID.test(siteId)) {
		refuse(`refused: ${role} ${JSON.stringify(siteId)} is not a proof- site (proof-<lowercase name>)`);
	}
	return siteId;
}

function requirePin(value, flag) {
	if (value === undefined || value === "") refuse(`${flag} is required: pass a stored 12-hex version pin, never rely on current.json`);
	if (!VERSION_PIN.test(value)) refuse(`${flag} ${JSON.stringify(value)} is not a 12-hex version pin`);
	return value;
}

/** Pure argument parsing/validation. Makes no network, filesystem-write or env-secret reads. */
export function parseArgs(argv = process.argv.slice(2)) {
	const valueFlags = new Set(["--site", "--front-a", "--front-b", "--engine-a", "--engine-b", "--engine-c", "--control-site", "--out", "--title"]);
	const given = {};
	let plan = false;
	let keep = false;
	let noControl = false;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--help" || arg === "-h") return { help: true };
		if (arg === "--plan" || arg === "--dry-run") {
			plan = true;
			continue;
		}
		if (arg === "--keep") {
			if (keep) refuse("--keep was given twice");
			keep = true;
			continue;
		}
		if (arg === "--no-control") {
			if (noControl) refuse("--no-control was given twice");
			noControl = true;
			continue;
		}
		if (arg === "--control-site" && noControl) refuse("--no-control and --control-site contradict each other");
		if (valueFlags.has(arg)) {
			if (Object.hasOwn(given, arg)) refuse(`${arg} was given twice`);
			const value = argv[++index];
			if (value === undefined || value.startsWith("--")) refuse(`${arg} needs a value`);
			given[arg] = value;
			continue;
		}
		refuse(`unknown argument: ${arg}`);
	}

	const site = given["--site"];
	if (!site) refuse("--site is required (a disposable site id starting with proof-)");
	assertProofSite(site, "site");

	let controlSite = null;
	if (noControl && given["--control-site"]) refuse("--no-control and --control-site contradict each other");
	if (noControl) {
		controlSite = null;
	} else {
		controlSite = given["--control-site"] ?? `${site}-control`;
		assertProofSite(controlSite, "control site");
		if (controlSite === site) refuse("the control site must differ from --site");
	}

	const pins = {
		engineA: requirePin(given["--engine-a"], "--engine-a"),
		frontA: requirePin(given["--front-a"], "--front-a"),
		engineB: requirePin(given["--engine-b"], "--engine-b"),
		frontB: requirePin(given["--front-b"], "--front-b"),
		engineC: given["--engine-c"] !== undefined ? requirePin(given["--engine-c"], "--engine-c") : null,
	};
	if (pins.frontA === pins.frontB) refuse("--front-a and --front-b must be different versions: change B is a different stored front");
	if (pins.engineA === pins.engineB) refuse("--engine-a and --engine-b must be different versions: the lifecycle includes an engine update");
	if (pins.engineC && (pins.engineC === pins.engineA || pins.engineC === pins.engineB)) {
		refuse("--engine-c must be a different engine version from --engine-a and --engine-b");
	}

	const outRoot = process.env.LIFECYCLE_OUT_ROOT || DEFAULT_OUT_ROOT;
	const out = resolve(given["--out"] ?? join(outRoot, site));
	const title = given["--title"] ?? "Lifecycle proof site";
	return { site, controlSite, pins, plan, keep, title, out };
}

/** The exact ordered plan, with env names only. Used by --plan and printed before a live run. */
export function formatPlan(options, { dryRun = true } = {}) {
	const { site, controlSite, pins, out, keep } = options;
	const steps = [];
	const add = (text) => steps.push(`${String(steps.length + 1).padStart(2, " ")}. ${text}`);
	const pairs = [
		`engine ${pins.engineA}+front ${pins.frontA}`,
		`engine ${pins.engineA}+front ${pins.frontB}`,
		`engine ${pins.engineB}+front ${pins.frontB}`,
		`engine ${pins.engineB}+front ${pins.frontA}`,
		...(pins.engineC ? [`engine ${pins.engineC}+front ${pins.frontA}`] : []),
	];
	add("capture fleet default current.json digest/version (read-only) and require it unchanged after every operation");
	add(`preflight stored pins read-only (${pairs.join("; ")}; engine-a empty.sql; proof ids unused) before any Cloudflare write`);
	add(`create disposable site ${site} with engine ${pins.engineA} + front ${pins.frontA} (createSite)`);
	if (controlSite) add(`create control disposable site ${controlSite} with engine ${pins.engineA} + front ${pins.frontA} (createSite)`);
	else add("control site disabled (--no-control)");
	add(`seed data/media sentinels via site API on ${site}${controlSite ? ` and ${controlSite}` : ""}; record entry/media ids and SHA-256 digests`);
	add(`verify baseline A live output (x-wh-engine=${pins.engineA}, x-wh-front=${pins.frontA}) + sentinels${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	add(`release change B: install front ${pins.frontB} on ${site} (engine ${pins.engineA} retained) via install-front.mjs; verify live B + sentinels${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	add(`seed B-time data/media sentinel on ${site}; record ids/digests and verify live B baseline`);
	add(`engine update retaining B: upload engine ${pins.engineB} + front ${pins.frontB} and sync schema on ${site}; verify live B + A/B sentinels preserved${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	add(`rollback front to A: install front ${pins.frontA} on ${site} (engine ${pins.engineB} retained); verify A+B sentinels preserved${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	add(`rollback engine to A: upload engine ${pins.engineA} + front ${pins.frontA} and sync schema on ${site}; verify baseline A restored + A+B sentinels preserved${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	if (pins.engineC) add(`optional engine-c: upload engine ${pins.engineC} + front ${pins.frontA} retaining A on ${site}; verify A restored + A/B sentinels${controlSite ? ", control unchanged" : ""}, defaults unchanged`);
	add(`delete disposable fixtures ${[site, controlSite].filter(Boolean).join(", ")} with delete-sites.mjs and verify Worker/D1/R2 gone${keep ? " (SKIPPED: --keep)" : ""}; verify defaults unchanged`);
	add("print one JSON summary line with stage timings/results/digests");
	const header = dryRun
		? "proof-lifecycle plan: argument validation only; no network/Cloudflare calls and no file writes"
		: "proof-lifecycle live run: performing the ordered steps below after preflight";
	return [
		header,
		`site          ${site}`,
		`control       ${controlSite ?? "(disabled)"}`,
		`pins          --engine-a=${pins.engineA} --front-a=${pins.frontA} --engine-b=${pins.engineB} --front-b=${pins.frontB}${pins.engineC ? ` --engine-c=${pins.engineC}` : ""}`,
		`out           ${out}`,
		"ordered plan",
		...steps.map((line) => `  ${line}`),
		"environment variables (names only; values are never printed)",
		...ENV_VAR_NAMES.map(({ name, note }) => `  ${name} (${note})`),
	].join("\n");
}

const decoder = new TextDecoder();

export function sha256Bytes(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

/** Stable SHA-256 over a JSON value, independent of object key insertion order. */
export function stableDigest(value) {
	const canonical = (input) => {
		if (Array.isArray(input)) return `[${input.map(canonical).join(",")}]`;
		if (input && typeof input === "object") {
			const keys = Object.keys(input).filter((key) => input[key] !== undefined).sort();
			return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(input[key])}`).join(",")}}`;
		}
		return JSON.stringify(input) ?? "null";
	};
	return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

/** Capture the fleet default current.json digest/version with a read-only store.get. */
export async function captureDefaults(store) {
	const bytes = await store.get("current.json");
	if (!bytes) refuse("current.json is missing from the releases bucket: cannot capture the fleet default");
	let parsed;
	try {
		parsed = JSON.parse(decoder.decode(bytes));
	} catch {
		refuse("current.json is not valid JSON: cannot capture the fleet default");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.version !== "string" || parsed.version.trim() === "") {
		refuse("current.json names no engine version: cannot capture the fleet default");
	}
	return {
		digest: sha256Bytes(bytes),
		bytes: bytes.length,
		version: parsed.version,
		front: typeof parsed.front === "string" ? parsed.front : null,
	};
}

export function sameDefaults(before, after) {
	if (!before || !after) return false;
	return before.digest === after.digest && before.version === after.version && (before.front ?? null) === (after.front ?? null);
}

/** Re-read current.json and throw DefaultsChangedError if anything about it changed or it vanished. */
export async function assertDefaultsUnchanged(before, store) {
	let after;
	try {
		after = await captureDefaults(store);
	} catch (error) {
		throw new DefaultsChangedError(before, null, `fleet default current.json could not be re-read after the operation (${error instanceof Error ? error.message : String(error)})`);
	}
	if (!sameDefaults(before, after)) {
		throw new DefaultsChangedError(
			before,
			after,
			`fleet default current.json changed: before ${before.version}/${before.front ?? "(no front)"} (${before.digest}) after ${after.version}/${after.front ?? "(no front)"} (${after.digest})`,
		);
	}
	return after;
}

/**
 * Read-only preflight of stored pins and every pair the lifecycle installs. Refuses missing,
 * incomplete or incompatible pins before any Cloudflare write. Never reads current.json.
 */
export async function checkPinCompatibility(store, pins) {
	const { openRelease, frontFingerprint, gunzip } = await import("../src/release.ts");
	const need = async (key) => {
		const bytes = await store.get(key);
		if (!bytes) refuse(`pinned release is incomplete: ${key} is missing from the store`);
		return bytes;
	};

	const fronts = {};
	for (const [label, version] of [
		["front-a", pins.frontA],
		["front-b", pins.frontB],
	]) {
		if (fronts[version]) continue;
		const manifestBytes = await need(`fronts/${version}/manifest.json`);
		let manifest;
		try {
			manifest = JSON.parse(decoder.decode(manifestBytes));
		} catch {
			refuse(`fronts/${version}/manifest.json is not valid JSON`);
		}
		if (manifest?.version !== version) refuse(`fronts/${version}/manifest.json names version ${JSON.stringify(manifest?.version)}, not ${version}`);
		if (typeof manifest.contract !== "string" || manifest.contract.trim() === "") refuse(`front ${version} (${label}) names no content contract`);
		const modulesBytes = await need(`fronts/${version}/modules.json.gz`);
		let modules;
		try {
			modules = JSON.parse(await gunzip(modulesBytes));
		} catch {
			refuse(`fronts/${version}/modules.json.gz is not readable`);
		}
		const actual = await frontFingerprint(modules, manifest.assets ?? {});
		if (actual !== version) refuse(`front ${version} does not match its bytes (${actual}): refusing a front whose stored bytes differ from its name`);
		fronts[version] = manifest;
	}

	const enginePins = [
		[pins.engineA, "engine-a"],
		[pins.engineB, "engine-b"],
		...(pins.engineC ? [[pins.engineC, "engine-c"]] : []),
	];
	const engines = {};
	for (const [version, label] of enginePins) {
		if (engines[version]) continue;
		const manifestBytes = await need(`releases/${version}/manifest.json`);
		let manifest;
		try {
			manifest = JSON.parse(decoder.decode(manifestBytes));
		} catch {
			refuse(`releases/${version}/manifest.json is not valid JSON`);
		}
		if (manifest?.version !== version) refuse(`releases/${version}/manifest.json names version ${JSON.stringify(manifest?.version)}, not ${version}`);
		if (!Array.isArray(manifest.contracts) || manifest.contracts.length === 0) {
			refuse(`engine ${version} (${label}) is not a split engine release: it lists no content contracts`);
		}
		const modulesBytes = await need(`releases/${version}/modules.json.gz`);
		try {
			const modules = JSON.parse(await gunzip(modulesBytes));
			if (!modules || typeof modules !== "object" || Array.isArray(modules)) throw new Error("not an object");
		} catch {
			refuse(`releases/${version}/modules.json.gz is not readable`);
		}
		engines[version] = manifest;
	}

	const engineA = engines[pins.engineA];
	if (engineA.hasEmptyDb !== true) {
		refuse(`engine ${pins.engineA} (--engine-a) has no stored empty database (hasEmptyDb is not true): createSite would fail after creating Cloudflare resources`);
	}
	const emptySql = await store.get(`releases/${pins.engineA}/empty.sql`);
	if (!emptySql || emptySql.length === 0) {
		refuse(`engine ${pins.engineA} (--engine-a) is missing releases/${pins.engineA}/empty.sql: createSite needs it, so refusing before any Cloudflare write`);
	}

	const pairs = [
		{ engine: pins.engineA, front: pins.frontA, label: "baseline A" },
		{ engine: pins.engineA, front: pins.frontB, label: "change B on engine-a" },
		{ engine: pins.engineB, front: pins.frontB, label: "engine update retaining B" },
		{ engine: pins.engineB, front: pins.frontA, label: "front rollback to A on engine-b" },
		...(pins.engineC ? [{ engine: pins.engineC, front: pins.frontA, label: "optional engine-c retaining A" }] : []),
	];
	for (const pair of pairs) {
		try {
			/* openRelease with both pins given never reads current.json; it checks the stored
			   manifest pair and their content contracts. */
			await openRelease(store, pair.engine, pair.front);
		} catch (error) {
			refuse(`incompatible pin combination for ${pair.label}: engine ${pair.engine} + front ${pair.front}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { engines, fronts, emptySqlBytes: emptySql.length };
}

/**
 * Delete one disposable fixture through delete-sites.mjs, refusing anything that is not a
 * proof-* site before spawning anything. Injected spawn is used by offline tests.
 */
export async function deleteProofFixture(siteId, { spawn = spawnSync, env = process.env, repo = REPO } = {}) {
	assertProofSite(siteId, "cleanup target");
	const script = join(repo, "packages/sites/scripts/delete-sites.mjs");
	const child = spawn(process.execPath, ["--experimental-transform-types", script, siteId], {
		env,
		encoding: "utf8",
		timeout: DELETE_TIMEOUT_MS,
		maxBuffer: 4 * 1024 * 1024,
	});
	const output = `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
	if (child.error) throw new Error(`delete-sites.mjs for ${siteId} failed: ${child.error.message}`);
	if (child.status !== 0) throw new Error(`delete-sites.mjs for ${siteId} exited ${child.status}: ${output}`);
	return { siteId, output };
}

// ---- Live-only helpers (after all arguments and --plan validation) ------------------------

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function readEnvironment(env = process.env) {
	const accountId = env.CLOUDFLARE_ACCOUNT_ID;
	const apiToken = env.CLOUDFLARE_API_TOKEN ?? env.CLOUDFLARE_SITES_TOKEN;
	const missing = [];
	if (!accountId) missing.push("CLOUDFLARE_ACCOUNT_ID");
	if (!apiToken) missing.push("CLOUDFLARE_API_TOKEN or CLOUDFLARE_SITES_TOKEN");
	if (missing.length) refuse(`missing required environment variable name(s): ${missing.join(", ")}`);
	const signingKeyFile = env.PLATFORM_SIGNING_KEY_FILE || DEFAULT_SIGNING_KEY;
	if (!existsSync(signingKeyFile)) refuse(`the platform signing key is not at ${signingKeyFile} (set PLATFORM_SIGNING_KEY_FILE)`);
	let signingJwk;
	try {
		const parsed = JSON.parse(readFileSync(signingKeyFile, "utf8"));
		signingJwk = parsed.private;
	} catch {
		refuse(`the platform signing key file ${signingKeyFile} is not readable JSON`);
	}
	if (!signingJwk || typeof signingJwk !== "object") refuse(`the platform signing key file ${signingKeyFile} has no private JWK`);
	return { account: { accountId, apiToken }, signingKeyFile, signingJwk };
}

async function siteApiCall({ base, siteId, jwk, siteToken, platformIdentity, path, method = "GET", body }) {
	const token = await siteToken(jwk, siteId, platformIdentity);
	const response = await fetch(`${base}${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": token,
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
		signal: AbortSignal.timeout(SITE_API_TIMEOUT_MS),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${method} ${path} → ${response.status}: ${text.slice(0, 300)}`);
	if (!text.trim()) return {};
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error(`${method} ${path} returned non-JSON: ${text.slice(0, 200)}`);
	}
	return parsed.data ?? parsed;
}

async function uploadMedia({ base, siteId, jwk, siteToken, platformIdentity, alt, caption, png }) {
	const token = await siteToken(jwk, siteId, platformIdentity);
	const form = new FormData();
	form.set("file", new Blob([png], { type: "image/png" }), "lifecycle-sentinel.png");
	form.set("alt", alt);
	form.set("caption", caption);
	form.set("width", "4");
	form.set("height", "4");
	const response = await fetch(`${base}/_emdash/api/media`, {
		method: "POST",
		headers: { "x-emdash-request": "1", "x-weareheadless-auth": token },
		body: form,
		signal: AbortSignal.timeout(SITE_API_TIMEOUT_MS),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`POST /_emdash/api/media → ${response.status}: ${text.slice(0, 300)}`);
	const body = JSON.parse(text);
	const item = (body.data ?? body).item;
	if (!item?.url) throw new Error("the media upload returned no item/url");
	return item;
}

async function seedSite({ base, siteId, jwk, siteToken, platformIdentity, variant }) {
	const tokenText = `lifecycle-sentinel-${variant}`;
	const slug = `proof-sentinel-${variant}`;
	const bodies = await siteApiCall({
		base,
		siteId,
		jwk,
		siteToken,
		platformIdentity,
		path: "/_emdash/api/content/products",
		method: "POST",
		body: {
			slug,
			data: {
				title: `Lifecycle sentinel ${variant}`,
				summary: `${tokenText} for ${siteId}`,
				body: [
					{
						_type: "block",
						_key: `block-${variant}`,
						style: "normal",
						children: [{ _type: "span", _key: `span-${variant}`, text: `${tokenText} for ${siteId}` }],
					},
				],
			},
		},
	});
	const created = bodies.item ?? bodies;
	if (!created?.id) throw new Error(`creating sentinel product ${slug} returned no id`);
	await siteApiCall({
		base,
		siteId,
		jwk,
		siteToken,
		platformIdentity,
		path: `/_emdash/api/content/products/${encodeURIComponent(created.id)}/publish`,
		method: "POST",
		body: {},
	});
	const readAnswer = await siteApiCall({
		base,
		siteId,
		jwk,
		siteToken,
		platformIdentity,
		path: `/_emdash/api/content/products/${encodeURIComponent(created.id)}`,
	});
	const readItem = readAnswer.item ?? readAnswer;
	const liveData = readItem.liveData ?? readItem.data ?? null;
	if (readItem.status !== "published" || !liveData) throw new Error(`sentinel product ${slug} did not publish (status ${readItem.status})`);
	const png = variant === "a" ? PNG : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4G6UBRwzEcQBGAhXxox6sKQAAAABJRU5ErkJggg==", "base64");
	const mediaItem = await uploadMedia({
		png,
		base,
		siteId,
		jwk,
		siteToken,
		platformIdentity,
		alt: `Lifecycle sentinel ${variant}`,
		caption: `sentinel ${variant} for ${siteId}`,
	});
	return {
		entry: {
			id: created.id,
			slug,
			path: `/products/${slug}`,
			status: "published",
			dataDigest: stableDigest(liveData),
			expectedText: tokenText,
		},
		media: {
			id: mediaItem.id,
			url: mediaItem.url,
			bytes: png.length,
			digest: sha256Bytes(png),
			alt: `Lifecycle sentinel ${variant}`,
			caption: `sentinel ${variant} for ${siteId}`,
		},
	};
}

async function verifySentinelEntry({ base, siteId, jwk, siteToken, platformIdentity, sentinel }) {
	const answer = await siteApiCall({
		base,
		siteId,
		jwk,
		siteToken,
		platformIdentity,
		path: `/_emdash/api/content/products/${encodeURIComponent(sentinel.id)}`,
	});
	const item = answer.item ?? answer;
	if (item.status !== "published") throw new Error(`sentinel ${sentinel.slug} is ${item.status ?? "missing"}, expected published`);
	if (item.slug !== sentinel.slug) throw new Error(`sentinel ${sentinel.id} has slug ${item.slug}, expected ${sentinel.slug}`);
	const live = item.liveData ?? item.data ?? null;
	if (!live) throw new Error(`sentinel ${sentinel.slug} has no live data`);
	const digest = stableDigest(live);
	if (digest !== sentinel.dataDigest) throw new Error(`sentinel ${sentinel.slug} data changed: expected ${sentinel.dataDigest}, got ${digest}`);
	return { id: item.id, slug: item.slug, status: item.status, dataDigest: digest };
}

async function verifyMedia({ base, media }) {
	const url = /^https?:\/\//.test(media.url) ? media.url : `${base}${media.url.startsWith("/") ? "" : "/"}${media.url}`;
	const response = await fetch(url, { headers: { "cache-control": "no-store" }, redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (response.status !== 200) throw new Error(`media ${media.id} (${media.url}) → ${response.status}`);
	const digest = sha256Bytes(bytes);
	if (digest !== media.digest) throw new Error(`media ${media.id} bytes changed: expected ${media.digest}, got ${digest}`);
	return { id: media.id, url: media.url, status: response.status, bytes: bytes.length, digest };
}

async function fetchLive(base, path) {
	const response = await fetch(`${base}${path}`, {
		// The dispatcher caches visitor GETs for 60 s regardless of cache-control; this is the
		// header its cacheable() treats as the owner's app view, so every proof read is fresh.
		headers: { "cache-control": "no-store", "sec-fetch-dest": "iframe" },
		redirect: "manual",
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	const bytes = new Uint8Array(await response.arrayBuffer());
	return {
		path,
		status: response.status,
		bytes: bytes.length,
		digest: sha256Bytes(bytes),
		front: response.headers.get("x-wh-front"),
		engine: response.headers.get("x-wh-engine"),
		text: decoder.decode(bytes),
	};
}

async function waitForServing(base, expected, paths = ["/"], timeoutMs = SERVE_TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs;
	let last = null;
	let streak = 0;
	while (Date.now() < deadline) {
		try {
			const pages = await Promise.all(paths.map((path) => fetchLive(base, path)));
			last = pages.map(({ path, status, engine, front }) => ({ path, status, engine, front }));
			if (pages.every((page) => page.status === 200 && page.engine === expected.engine && page.front === expected.front)) {
				streak += 1;
				if (streak >= 2) return;
			} else {
				console.log(`  waiting for ${base} to converge: ${JSON.stringify(last)}`);
				streak = 0;
			}
		} catch (error) {
			last = { error: error instanceof Error ? error.message : String(error) };
			streak = 0;
		}
		await sleep(1500);
	}
	throw new Error(`site ${base} did not serve engine ${expected.engine} + front ${expected.front} in ${timeoutMs / 1000} s (last ${JSON.stringify(last)})`);
}

async function verifySiteState({ base, siteId, jwk, siteToken, platformIdentity, expected, sentinels, medias, baseline = null }) {
	if (sentinels.length > 1) await waitForServing(base, expected, ["/", ...sentinels.map(({ path }) => path)]);
	const home = await fetchLive(base, "/");
	if (home.status !== 200) throw new Error(`GET / on ${base} → ${home.status}`);
	if (home.engine !== expected.engine || home.front !== expected.front) {
		throw new Error(`${base} serves engine ${home.engine ?? "(none)"} + front ${home.front ?? "(none)"}, expected engine ${expected.engine} + front ${expected.front}`);
	}
	const pages = {};
	const entries = [];
	for (const sentinel of sentinels) {
		const entry = await verifySentinelEntry({ base, siteId, jwk, siteToken, platformIdentity, sentinel });
		const page = await fetchLive(base, sentinel.path);
		if (page.status !== 200) throw new Error(`GET ${sentinel.path} on ${base} → ${page.status}`);
		if (page.engine !== expected.engine || page.front !== expected.front) {
			throw new Error(`${sentinel.path} serves engine ${page.engine ?? "(none)"} + front ${page.front ?? "(none)"}, expected engine ${expected.engine} + front ${expected.front}`);
		}
		if (!page.text.includes(sentinel.expectedText)) throw new Error(`live ${sentinel.path} does not contain sentinel text ${sentinel.expectedText}`);
		pages[sentinel.slug] = { path: sentinel.path, status: page.status, digest: page.digest };
		entries.push(entry);
	}
	const media = [];
	for (const item of medias) media.push(await verifyMedia({ base, media: item }));
	if (baseline) {
		if (home.digest !== baseline.homeDigest) {
			throw new Error(`live / changed since baseline: expected ${baseline.homeDigest}, got ${home.digest}`);
		}
		for (const [slug, info] of Object.entries(baseline.pages)) {
			if (!pages[slug]) throw new Error(`baseline sentinel page ${slug} was not verified`);
			if (pages[slug].digest !== info.digest) {
				throw new Error(`live ${info.path} changed since baseline: expected ${info.digest}, got ${pages[slug].digest}`);
			}
		}
	}
	return { engine: home.engine, front: home.front, homeStatus: home.status, homeDigest: home.digest, pages, entries, media };
}

async function verifyControlUnchanged({ base, siteId, jwk, siteToken, platformIdentity, expected, sentinel, media, baseline }) {
	const snapshot = await verifySiteState({ base, siteId, jwk, siteToken, platformIdentity, expected, sentinels: [sentinel], medias: [media], baseline });
	return {
		engine: snapshot.engine,
		front: snapshot.front,
		homeDigest: snapshot.homeDigest,
		pageDigest: snapshot.pages[sentinel.slug]?.digest ?? null,
		mediaDigest: snapshot.media[0]?.digest ?? null,
	};
}

async function updateSiteEngine({ provision, releaseLib, cf, store, siteId, engine, expectedFront, signingJwk }) {
	const { findDatabase, siteEngine, siteFront, siteNames, sitePlacement, siteUrl, syncSiteSchema, uploadSiteScript } = provision;
	const { openRelease } = releaseLib;
	const placement = await sitePlacement(cf, siteId);
	if (!placement) throw new LifecycleRefusal(`site ${siteId} has no Worker: cannot update its engine`);
	const databaseId = await findDatabase(cf, siteNames(siteId).database);
	if (!databaseId) throw new LifecycleRefusal(`site ${siteId} has no database ${siteNames(siteId).database}: refusing to upload a Worker without its DB binding`);
	const installedFront = await siteFront(cf, siteId, placement);
	if (installedFront !== expectedFront) {
		throw new LifecycleRefusal(`site ${siteId} carries front ${installedFront ?? "(none)"}, expected ${expectedFront} before updating to engine ${engine}`);
	}
	const installedEngine = await siteEngine(cf, siteId, placement);
	if (installedEngine === engine) throw new LifecycleRefusal(`site ${siteId} already runs engine ${engine}`);
	const release = await openRelease(store, engine, expectedFront);
	const url = siteUrl(siteId, placement);
	await uploadSiteScript(cf, release, { siteId, databaseId, placement, url });
	await syncSiteSchema(siteId, signingJwk, 90_000, url, release.manifest.version);
	return { siteId, placement, fromEngine: installedEngine, engine, front: expectedFront };
}

async function verifyFixtureDeleted({ cloudflareLib, provision, account, siteId }) {
	const cf = cloudflareLib(account);
	const names = provision.siteNames(siteId);
	const placement = await provision.sitePlacement(cf, siteId);
	const database = await provision.findDatabase(cf, names.database);
	const bucketGone = await cf
		.call("GET", `/r2/buckets/${names.bucket}`)
		.then(() => false)
		.catch((error) => error?.status === 404);
	return {
		workerGone: placement === null,
		placement,
		databaseGone: database === null,
		databaseId: database,
		bucketGone,
	};
}

async function runLive(options, environment, log) {
	const { account, signingJwk } = environment;
	const { cloudflare } = await import("../src/cloudflare.ts");
	const provision = await import("../src/provision.ts");
	const releaseLib = await import("../src/release.ts");
	const { siteToken } = await import("../src/token.ts");
	const { installFront } = await import("./install-front.mjs");
	const { createSite, findDatabase, listSites, siteNames, PLATFORM_IDENTITY } = provision;
	const { openRelease, r2RestStore } = releaseLib;

	const cf = cloudflare(account);
	const store = r2RestStore(account);
	mkdirSync(options.out, { recursive: true });

	const stages = [];
	const seeded = {
		test: { a: null, b: null },
		control: { a: null },
	};
	let defaultsBefore = null;
	let defaultsAfter = null;
	let failure = null;
	let testUrl = null;
	let controlUrl = null;
	let baselineA = null;
	let baselineB = null;
	let controlBaseline = null;
	const attemptedFixtures = [];
	const deletion = { skipped: false, verified: false, test: null, control: null };

	const operation = async (name, fn) => {
		const started = Date.now();
		try {
			const result = await fn();
			const after = await assertDefaultsUnchanged(defaultsBefore, store);
			defaultsAfter = after;
			const record = {
				name,
				ms: Date.now() - started,
				ok: true,
				defaultsDigest: after.digest,
				...(result !== undefined ? { result } : {}),
			};
			stages.push(record);
			log(`  ${name}: ${record.ms} ms`);
			return result;
		} catch (error) {
			const record = { name, ms: Date.now() - started, ok: false, error: error instanceof Error ? error.message : String(error) };
			stages.push(record);
			log(`  ${name}: FAILED after ${record.ms} ms: ${record.error}`);
			throw error;
		}
	};

	const apiContext = (base, siteId) => ({ base, siteId, jwk: signingJwk, siteToken, platformIdentity: PLATFORM_IDENTITY });
	const testApi = () => apiContext(testUrl, options.site);
	const controlApi = () => apiContext(controlUrl, options.controlSite);
	const expectedTest = (engine, front) => ({ engine, front });

	try {
		defaultsBefore = await captureDefaults(store);

		await operation("preflight", async () => {
			const compatibility = await checkPinCompatibility(store, options.pins);
			const existing = await listSites(cf);
			const conflicts = existing.filter((entry) => entry.siteId === options.site || entry.siteId === options.controlSite).map((entry) => entry.siteId);
			if (conflicts.length) refuse(`${[...new Set(conflicts)].join(", ")} already exist(s); pick a new proof- name (existing sites will not be touched)`);
			for (const siteId of [options.site, options.controlSite].filter(Boolean)) {
				const absent = await verifyFixtureDeleted({ cloudflareLib: cloudflare, provision, account, siteId });
				if (!absent.workerGone || !absent.databaseGone || !absent.bucketGone) {
					refuse(`cannot confirm ${siteId} has no existing Worker, database or media bucket`);
				}
			}
			return { engines: Object.keys(compatibility.engines), fronts: Object.keys(compatibility.fronts), existingSite: false };
		});

		const releaseA = await openRelease(store, options.pins.engineA, options.pins.frontA);

		await operation("create test site", async () => {
			attemptedFixtures.push(options.site);
			const created = await createSite(cf, releaseA, {
				siteId: options.site,
				title: options.title,
				signingJwk,
				log: ({ step, ms }) => log(`    ${options.site} ${step}${ms ? `: ${ms} ms` : ""}`),
			});
			testUrl = created.url;
			return { site: options.site, url: testUrl, databaseId: created.databaseId, engine: options.pins.engineA, front: options.pins.frontA };
		});

		if (options.controlSite) {
			await operation("create control site", async () => {
				attemptedFixtures.push(options.controlSite);
				const created = await createSite(cf, releaseA, {
					siteId: options.controlSite,
					title: `${options.title} (control)`,
					signingJwk,
					log: ({ step, ms }) => log(`    ${options.controlSite} ${step}${ms ? `: ${ms} ms` : ""}`),
				});
				controlUrl = created.url;
				return { site: options.controlSite, url: controlUrl, databaseId: created.databaseId, engine: options.pins.engineA, front: options.pins.frontA };
			});
		}

		await operation("seed test sentinel A", async () => {
			seeded.test.a = await seedSite({ ...testApi(), variant: "a" });
			return { pageId: seeded.test.a.entry.id, slug: seeded.test.a.entry.slug, dataDigest: seeded.test.a.entry.dataDigest, mediaId: seeded.test.a.media.id, mediaDigest: seeded.test.a.media.digest };
		});

		if (options.controlSite) {
			await operation("seed control sentinel A", async () => {
				seeded.control.a = await seedSite({ ...controlApi(), variant: "a" });
				return { pageId: seeded.control.a.entry.id, slug: seeded.control.a.entry.slug, dataDigest: seeded.control.a.entry.dataDigest, mediaId: seeded.control.a.media.id, mediaDigest: seeded.control.a.media.digest };
			});
		}

		await operation("verify baseline A", async () => {
			await waitForServing(testUrl, expectedTest(options.pins.engineA, options.pins.frontA));
			baselineA = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineA, options.pins.frontA),
				sentinels: [seeded.test.a.entry],
				medias: [seeded.test.a.media],
			});
			let control = null;
			if (options.controlSite) {
				controlBaseline = await verifySiteState({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinels: [seeded.control.a.entry],
					medias: [seeded.control.a.media],
				});
				control = {
					engine: controlBaseline.engine,
					front: controlBaseline.front,
					homeDigest: controlBaseline.homeDigest,
					pageDigest: controlBaseline.pages[seeded.control.a.entry.slug]?.digest ?? null,
					mediaDigest: controlBaseline.media[0]?.digest ?? null,
				};
			}
			return { test: { engine: baselineA.engine, front: baselineA.front, homeDigest: baselineA.homeDigest, pages: baselineA.pages }, control };
		});

		await operation("release front B", async () => {
			const install = await installFront({ store, cf, site: options.site, front: options.pins.frontB, log: (line) => log(`    ${line}`) });
			if (install.engine !== options.pins.engineA) {
				throw new LifecycleRefusal(`install-front reported engine ${install.engine}, expected ${options.pins.engineA}: a front release must not move the site's engine`);
			}
			await waitForServing(testUrl, expectedTest(options.pins.engineA, options.pins.frontB));
			const snapshot = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineA, options.pins.frontB),
				sentinels: [seeded.test.a.entry],
				medias: [seeded.test.a.media],
			});
			let control = null;
			if (options.controlSite) {
				control = await verifyControlUnchanged({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinel: seeded.control.a.entry,
					media: seeded.control.a.media,
					baseline: controlBaseline,
				});
			}
			return { from: install.from, front: install.front, engine: install.engine, homeDigest: snapshot.homeDigest, control };
		});

		await operation("seed B-time sentinel", async () => {
			seeded.test.b = await seedSite({ ...testApi(), variant: "b" });
			if (seeded.test.b.media.id === seeded.test.a.media.id) throw new Error("B did not create a distinct media item");
			await waitForServing(testUrl, expectedTest(options.pins.engineA, options.pins.frontB));
			baselineB = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineA, options.pins.frontB),
				sentinels: [seeded.test.a.entry, seeded.test.b.entry],
				medias: [seeded.test.a.media, seeded.test.b.media],
			});
			let control = null;
			if (options.controlSite) {
				control = await verifyControlUnchanged({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinel: seeded.control.a.entry,
					media: seeded.control.a.media,
					baseline: controlBaseline,
				});
			}
			return {
				pageId: seeded.test.b.entry.id,
				slug: seeded.test.b.entry.slug,
				dataDigest: seeded.test.b.entry.dataDigest,
				mediaId: seeded.test.b.media.id,
				mediaDigest: seeded.test.b.media.digest,
				baseline: { engine: baselineB.engine, front: baselineB.front, homeDigest: baselineB.homeDigest, pages: baselineB.pages },
				control,
			};
		});

		await operation("engine update retaining B", async () => {
			const update = await updateSiteEngine({
				provision,
				releaseLib,
				cf,
				store,
				siteId: options.site,
				engine: options.pins.engineB,
				expectedFront: options.pins.frontB,
				signingJwk,
			});
			await waitForServing(testUrl, expectedTest(options.pins.engineB, options.pins.frontB));
			const snapshot = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineB, options.pins.frontB),
				sentinels: [seeded.test.a.entry, seeded.test.b.entry],
				medias: [seeded.test.a.media, seeded.test.b.media],
				baseline: baselineB,
			});
			let control = null;
			if (options.controlSite) {
				control = await verifyControlUnchanged({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinel: seeded.control.a.entry,
					media: seeded.control.a.media,
					baseline: controlBaseline,
				});
			}
			return { fromEngine: update.fromEngine, engine: snapshot.engine, front: snapshot.front, homeDigest: snapshot.homeDigest, pages: snapshot.pages, control };
		});

		await operation("rollback front to A", async () => {
			const install = await installFront({ store, cf, site: options.site, front: options.pins.frontA, log: (line) => log(`    ${line}`) });
			if (install.engine !== options.pins.engineB) {
				throw new LifecycleRefusal(`install-front reported engine ${install.engine}, expected ${options.pins.engineB} during rollback`);
			}
			await waitForServing(testUrl, expectedTest(options.pins.engineB, options.pins.frontA));
			const snapshot = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineB, options.pins.frontA),
				sentinels: [seeded.test.a.entry, seeded.test.b.entry],
				medias: [seeded.test.a.media, seeded.test.b.media],
			});
			let control = null;
			if (options.controlSite) {
				control = await verifyControlUnchanged({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinel: seeded.control.a.entry,
					media: seeded.control.a.media,
					baseline: controlBaseline,
				});
			}
			return { from: install.from, front: install.front, engine: install.engine, homeDigest: snapshot.homeDigest, pages: snapshot.pages, control };
		});

		await operation("rollback engine to A", async () => {
			const update = await updateSiteEngine({
				provision,
				releaseLib,
				cf,
				store,
				siteId: options.site,
				engine: options.pins.engineA,
				expectedFront: options.pins.frontA,
				signingJwk,
			});
			await waitForServing(testUrl, expectedTest(options.pins.engineA, options.pins.frontA));
			const snapshot = await verifySiteState({
				...testApi(),
				expected: expectedTest(options.pins.engineA, options.pins.frontA),
				sentinels: [seeded.test.a.entry, seeded.test.b.entry],
				medias: [seeded.test.a.media, seeded.test.b.media],
				baseline: baselineA,
			});
			let control = null;
			if (options.controlSite) {
				control = await verifyControlUnchanged({
					...controlApi(),
					expected: expectedTest(options.pins.engineA, options.pins.frontA),
					sentinel: seeded.control.a.entry,
					media: seeded.control.a.media,
					baseline: controlBaseline,
				});
			}
			return { fromEngine: update.fromEngine, engine: snapshot.engine, front: snapshot.front, homeDigest: snapshot.homeDigest, pages: snapshot.pages, control, dataPreserved: true };
		});

		if (options.pins.engineC) {
			await operation("optional engine-c update retaining A", async () => {
				const update = await updateSiteEngine({
					provision,
					releaseLib,
					cf,
					store,
					siteId: options.site,
					engine: options.pins.engineC,
					expectedFront: options.pins.frontA,
					signingJwk,
				});
				await waitForServing(testUrl, expectedTest(options.pins.engineC, options.pins.frontA));
				const snapshot = await verifySiteState({
					...testApi(),
					expected: expectedTest(options.pins.engineC, options.pins.frontA),
					sentinels: [seeded.test.a.entry, seeded.test.b.entry],
					medias: [seeded.test.a.media, seeded.test.b.media],
					baseline: baselineA,
				});
				let control = null;
				if (options.controlSite) {
					control = await verifyControlUnchanged({
						...controlApi(),
						expected: expectedTest(options.pins.engineA, options.pins.frontA),
						sentinel: seeded.control.a.entry,
						media: seeded.control.a.media,
						baseline: controlBaseline,
					});
				}
				return { fromEngine: update.fromEngine, engine: snapshot.engine, front: snapshot.front, homeDigest: snapshot.homeDigest, pages: snapshot.pages, control };
			});
		}
	} catch (error) {
		failure = error;
		process.exitCode = 1;
		log(`proof-lifecycle: FAILED: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		const fixtureIds = [...new Set(attemptedFixtures)];
		if (options.keep) {
			deletion.skipped = true;
			stages.push({ name: "cleanup skipped (--keep)", ms: 0, ok: true });
			log(`keep: ${fixtureIds.join(", ") || "(no fixtures)"} left running`);
		} else {
			for (const id of fixtureIds) {
				const started = Date.now();
				const role = id === options.site ? "test" : "control";
				try {
					await deleteProofFixture(id);
					const gone = await verifyFixtureDeleted({ cloudflareLib: cloudflare, provision, account, siteId: id });
					const verified = gone.workerGone && gone.databaseGone && gone.bucketGone;
					deletion[role] = { siteId: id, deleted: true, verified, ms: Date.now() - started, ...gone };
					stages.push({ name: `delete ${id}`, ms: Date.now() - started, ok: verified, result: { workerGone: gone.workerGone, databaseGone: gone.databaseGone, bucketGone: gone.bucketGone } });
					log(`  delete ${id}: Worker ${gone.workerGone ? "gone" : `still ${gone.placement}`}, D1 ${gone.databaseGone ? "gone" : `still ${gone.databaseId}`}, R2 ${gone.bucketGone ? "gone" : "still there"} (${Date.now() - started} ms)`);
					if (!verified) throw new Error(`fixture ${id} is not fully gone after deletion: ${JSON.stringify(gone)}`);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					deletion[role] = { siteId: id, deleted: false, verified: false, ms: Date.now() - started, error: message };
					stages.push({ name: `delete ${id}`, ms: Date.now() - started, ok: false, error: message });
					log(`  delete ${id}: FAILED: ${message}`);
					if (!failure) failure = error;
					process.exitCode = 1;
				}
				try {
					const afterDelete = await assertDefaultsUnchanged(defaultsBefore, store);
					defaultsAfter = afterDelete;
					stages.push({ name: `verify fleet defaults after delete ${id}`, ms: 0, ok: true, defaultsDigest: afterDelete.digest });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					stages.push({ name: `verify fleet defaults after delete ${id}`, ms: 0, ok: false, error: message });
					log(`  verify fleet defaults after delete ${id}: FAILED: ${message}`);
					if (!failure) failure = error;
					process.exitCode = 1;
				}
			}
			if (fixtureIds.length > 0) {
				try {
					const after = await assertDefaultsUnchanged(defaultsBefore, store);
					defaultsAfter = after;
					stages.push({ name: "verify fleet defaults after cleanup", ms: 0, ok: true, defaultsDigest: after.digest });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					stages.push({ name: "verify fleet defaults after cleanup", ms: 0, ok: false, error: message });
					if (!failure) failure = error;
					process.exitCode = 1;
				}
			}
			const roles = ["test", ...(options.controlSite ? ["control"] : [])];
			deletion.verified = fixtureIds.length > 0 && roles.every((role) => deletion[role]?.verified === true);
		}

		if (!defaultsAfter) {
			try {
				defaultsAfter = await captureDefaults(store);
			} catch {
				/* recorded as unchanged:false below */
			}
		}
		const defaults = {
			before: defaultsBefore,
			after: defaultsAfter,
			unchanged: sameDefaults(defaultsBefore, defaultsAfter),
		};
		const summary = {
			site: options.site,
			controlSite: options.controlSite,
			url: testUrl,
			controlUrl,
			pins: options.pins,
			defaults,
			sentinels: {
				test: {
					a: seeded.test.a ? { pageId: seeded.test.a.entry.id, slug: seeded.test.a.entry.slug, dataDigest: seeded.test.a.entry.dataDigest, mediaId: seeded.test.a.media.id, mediaUrl: seeded.test.a.media.url, mediaDigest: seeded.test.a.media.digest } : null,
					b: seeded.test.b ? { pageId: seeded.test.b.entry.id, slug: seeded.test.b.entry.slug, dataDigest: seeded.test.b.entry.dataDigest, mediaId: seeded.test.b.media.id, mediaUrl: seeded.test.b.media.url, mediaDigest: seeded.test.b.media.digest } : null,
				},
				control: seeded.control.a ? { pageId: seeded.control.a.entry.id, slug: seeded.control.a.entry.slug, dataDigest: seeded.control.a.entry.dataDigest, mediaId: seeded.control.a.media.id, mediaUrl: seeded.control.a.media.url, mediaDigest: seeded.control.a.media.digest } : null,
			},
			baselines: {
				a: baselineA ? { engine: baselineA.engine, front: baselineA.front, homeDigest: baselineA.homeDigest, pages: baselineA.pages } : null,
				b: baselineB ? { engine: baselineB.engine, front: baselineB.front, homeDigest: baselineB.homeDigest, pages: baselineB.pages } : null,
				control: controlBaseline ? { engine: controlBaseline.engine, front: controlBaseline.front, homeDigest: controlBaseline.homeDigest, pages: controlBaseline.pages } : null,
			},
			stages,
			deletion,
			failure: failure ? (failure instanceof Error ? failure.message : String(failure)) : null,
			out: options.out,
		};
		mkdirSync(options.out, { recursive: true });
		writeFileSync(join(options.out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
		const compact = {
			site: summary.site,
			controlSite: summary.controlSite,
			url: summary.url,
			controlUrl: summary.controlUrl,
			pins: summary.pins,
			defaults: summary.defaults,
			sentinels: summary.sentinels,
			baselines: summary.baselines,
			stages: summary.stages.map((stage) => ({
				name: stage.name,
				ms: stage.ms,
				ok: stage.ok,
				...(stage.defaultsDigest ? { defaultsDigest: stage.defaultsDigest } : {}),
				...(stage.result !== undefined ? { result: stage.result } : {}),
				...(stage.error ? { error: stage.error } : {}),
			})),
			deletion: summary.deletion,
			failure: summary.failure,
			out: summary.out,
		};
		console.log(JSON.stringify(compact));
	}
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(USAGE);
		return;
	}
	if (options.plan) {
		console.log(formatPlan(options, { dryRun: true }));
		return;
	}
	const environment = readEnvironment();
	console.log(formatPlan(options, { dryRun: false }));
	await runLive(options, environment, (line) => console.log(line));
}

if (isMain) {
	try {
		await main();
	} catch (error) {
		if (error instanceof LifecycleRefusal) {
			console.error(`proof-lifecycle: REFUSED: ${error.message}`);
		} else {
			console.error(`proof-lifecycle: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
		}
		process.exit(1);
	}
}
