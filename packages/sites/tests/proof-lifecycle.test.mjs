/**
 * Offline safety tests for `proof-lifecycle.mjs`.
 *
 * These prove the disposable-only gates, pin validation, `--plan`/`--dry-run` zero-call
 * behaviour, stored-pin compatibility refusals, fleet-default digest guards and cleanup
 * refusal without any Cloudflare, R2 or site network call.
 *
 *   node --experimental-transform-types --test tests/proof-lifecycle.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import {
	DefaultsChangedError,
	LifecycleRefusal,
	assertDefaultsUnchanged,
	assertProofSite,
	captureDefaults,
	checkPinCompatibility,
	deleteProofFixture,
	formatPlan,
	parseArgs,
	sameDefaults,
	stableDigest,
} from "../scripts/proof-lifecycle.mjs";
import { frontFingerprint } from "../src/release.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/proof-lifecycle.mjs", import.meta.url));
const PINS = {
	"--front-a": "111111111111",
	"--front-b": "222222222222",
	"--engine-a": "aaaaaaaaaaaa",
	"--engine-b": "bbbbbbbbbbbb",
};

const validArgv = (extra = []) => [
	"--site",
	"proof-lifecycle-test",
	"--front-a",
	PINS["--front-a"],
	"--front-b",
	PINS["--front-b"],
	"--engine-a",
	PINS["--engine-a"],
	"--engine-b",
	PINS["--engine-b"],
	...extra,
];

const cleanEnv = (extra = {}) => {
	const env = { ...process.env };
	for (const key of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_SITES_TOKEN", "PLATFORM_SIGNING_KEY_FILE", "LIFECYCLE_OUT_ROOT"]) delete env[key];
	return { ...env, ...extra };
};

const runScript = (args, { env = cleanEnv(), preload = null } = {}) => {
	const nodeArgs = [...(preload ? ["--import", pathToFileURL(preload).href] : []), "--experimental-transform-types", SCRIPT, ...args];
	return spawnSync(process.execPath, nodeArgs, { encoding: "utf8", env, timeout: 30_000 });
};

const bytes = (text) => new Uint8Array(gzipSync(Buffer.from(text, "utf8")));
const plain = (value) => new Uint8Array(Buffer.from(JSON.stringify(value), "utf8"));

async function frontObjects({ contract = "content-v1", modules = { "front/entry.mjs": "export default { render() {} };\n" }, assets = { "/_front/app.css": { hash: "a".repeat(32), size: 12, contentType: "text/css" } } } = {}) {
	const version = await frontFingerprint(modules, assets);
	const manifest = { version, createdAt: "2026-12-14T00:00:00.000Z", contract, assets, designs: {} };
	return {
		version,
		objects: {
			[`fronts/${version}/manifest.json`]: plain(manifest),
			[`fronts/${version}/modules.json.gz`]: bytes(JSON.stringify(modules)),
		},
	};
}

function engineObjects(version, { contracts = ["content-v1"], hasEmptyDb = true, includeEmptySql = true } = {}) {
	const manifest = {
		version,
		createdAt: "2026-12-14T00:00:00.000Z",
		mainModule: "main.mjs",
		compatibilityDate: "2026-01-01",
		compatibilityFlags: [],
		crons: [],
		exports: {},
		headers: null,
		assets: {},
		hasEmptyDb,
		contracts,
	};
	return {
		[`releases/${version}/manifest.json`]: plain(manifest),
		[`releases/${version}/modules.json.gz`]: bytes(JSON.stringify({ "main.mjs": "export default { fetch() {} };\n" })),
		...(includeEmptySql ? { [`releases/${version}/empty.sql`]: new Uint8Array(Buffer.from("CREATE TABLE fixture(x);\n", "utf8")) } : {}),
	};
}

function fakeStore(objects) {
	const reads = [];
	const writes = [];
	return {
		reads,
		writes,
		async get(key) {
			reads.push(key);
			return objects[key] ?? null;
		},
		async put(key) {
			writes.push(key);
			throw new Error(`a read-only check wrote ${key}`);
		},
	};
}

describe("argument safety gates", () => {
	it("refuses a non-proof site id and non-proof control site id", () => {
		assert.throws(
			() => parseArgs(["--site", "customer-site", ...validArgv().slice(2)]),
			(error) => error instanceof LifecycleRefusal && /refused: site "customer-site" is not a proof- site/.test(error.message),
		);
		assert.throws(
			() => parseArgs(validArgv(["--control-site", "fresh-start"])),
			(error) => error instanceof LifecycleRefusal && /refused: control site "fresh-start" is not a proof- site/.test(error.message),
		);
		assert.throws(() => assertProofSite("weareheadless-38cc74", "cleanup target"), /refused: cleanup target "weareheadless-38cc74" is not a proof- site/);
		assert.equal(assertProofSite("proof-lifecycle-test", "site"), "proof-lifecycle-test");
	});

	it("refuses a derived control site id that would exceed SITE_ID length", () => {
		const longSite = `proof-${"a".repeat(36)}`; // 42 chars, valid alone; -control would be 50
		assert.ok(/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/.test(longSite));
		const argv = validArgv();
		argv[1] = longSite;
		assert.throws(() => parseArgs(argv), /refused: control site .* is not a proof- site/);
	});

	it("refuses every missing pin, malformed pins and duplicate pins", () => {
		for (const [flag, message] of [
			["--front-a", "--front-a is required"],
			["--front-b", "--front-b is required"],
			["--engine-a", "--engine-a is required"],
			["--engine-b", "--engine-b is required"],
		]) {
			const argv = validArgv();
			const at = argv.indexOf(flag);
			argv.splice(at, 2);
			assert.throws(() => parseArgs(argv), (error) => error instanceof LifecycleRefusal && error.message.includes(message), `${flag} missing`);
		}
		for (const flag of Object.keys(PINS)) {
			const argv = validArgv();
			argv[argv.indexOf(flag) + 1] = "not-a-version";
			assert.throws(() => parseArgs(argv), (error) => error instanceof LifecycleRefusal && error.message.includes(`${flag} "not-a-version" is not a 12-hex version pin`));
		}
		const sameFront = validArgv();
		sameFront[sameFront.indexOf("--front-b") + 1] = PINS["--front-a"];
		assert.throws(() => parseArgs(sameFront), /--front-a and --front-b must be different versions/);
		const sameEngine = validArgv();
		sameEngine[sameEngine.indexOf("--engine-b") + 1] = PINS["--engine-a"];
		assert.throws(() => parseArgs(sameEngine), /--engine-a and --engine-b must be different versions/);
		assert.throws(() => parseArgs(validArgv(["--engine-c", PINS["--engine-a"]])), /--engine-c must be a different engine version/);
	});

	it("refuses unknown/duplicate/contradictory flags and parses valid arguments", () => {
		assert.throws(() => parseArgs(validArgv(["--promote"])), /unknown argument: --promote/);
		assert.throws(() => parseArgs(validArgv(["--site", "proof-other"])), /--site was given twice/);
		assert.throws(() => parseArgs(validArgv(["--no-control", "--control-site", "proof-other-control"])), /--no-control and --control-site contradict each other/);
		assert.throws(() => parseArgs(validArgv(["--keep", "--keep"])), /--keep was given twice/);
		assert.deepEqual(parseArgs(validArgv(["--plan"])).plan, true);
		assert.deepEqual(parseArgs(validArgv(["--dry-run"])).plan, true);
		assert.equal(parseArgs(validArgv(["--no-control"])).controlSite, null);
		const parsed = parseArgs(validArgv(["--engine-c", "cccccccccccc", "--keep", "--out", "/tmp/proof-lifecycle-out"]));
		assert.equal(parsed.site, "proof-lifecycle-test");
		assert.equal(parsed.controlSite, "proof-lifecycle-test-control");
		assert.equal(parsed.pins.engineC, "cccccccccccc");
		assert.equal(parsed.keep, true);
		assert.equal(parsed.out, "/tmp/proof-lifecycle-out");
		assert.equal(parseArgs(["--help"]).help, true);
	});
});

describe("plan and dry-run make zero network/Cloudflare calls", () => {
	it("prints the ordered plan and env names, never secret values, and calls no fetch", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-proof-lifecycle-"));
		try {
			const preload = join(root, "spy-fetch.mjs");
			const fetchLog = join(root, "fetch.log");
			const out = join(root, "out-never-created");
			await writeFile(
				preload,
				`import { appendFileSync } from "node:fs";
globalThis.fetch = async (input) => {
	const log = process.env.WH_FETCH_LOG;
	if (log) appendFileSync(log, String(input && input.url ? input.url : input) + "\\n");
	throw new Error("fetch was called during --plan: " + input);
};
`,
			);
			const env = cleanEnv({
				CLOUDFLARE_ACCOUNT_ID: "fake-account-secret-xyz",
				CLOUDFLARE_API_TOKEN: "fake-token-secret-xyz",
				CLOUDFLARE_SITES_TOKEN: "fake-sites-secret-xyz",
				PLATFORM_SIGNING_KEY_FILE: join(root, "missing-key.json"),
				WH_FETCH_LOG: fetchLog,
			});
			const run = runScript([...validArgv(["--plan", "--out", out])], { env, preload });
			assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
			assert.equal(existsSync(fetchLog), false, "fetch was called");
			assert.equal(existsSync(out), false, "--plan created its output directory");
			assert.match(run.stdout, /proof-lifecycle plan: argument validation only/);

			const markers = [
				"capture fleet default current.json",
				"preflight stored pins",
				"create disposable site proof-lifecycle-test",
				"create control disposable site proof-lifecycle-test-control",
				"seed data/media sentinels",
				"verify baseline A",
				"release change B",
				"seed B-time data/media sentinel",
				"engine update retaining B",
				"rollback front to A",
				"rollback engine to A",
				"delete disposable fixtures proof-lifecycle-test, proof-lifecycle-test-control",
				"print one JSON summary line",
			];
			let previous = -1;
			for (const marker of markers) {
				const at = run.stdout.indexOf(marker);
				assert.ok(at > previous, `plan marker out of order or missing: ${marker}\n${run.stdout}`);
				previous = at;
			}
			for (const name of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_SITES_TOKEN", "PLATFORM_SIGNING_KEY_FILE", "LIFECYCLE_OUT_ROOT"]) {
				assert.ok(run.stdout.includes(name), `plan should print env name ${name}`);
			}
			for (const secret of ["fake-account-secret-xyz", "fake-token-secret-xyz", "fake-sites-secret-xyz"]) {
				assert.ok(!run.stdout.includes(secret), `plan printed a secret value ${secret}`);
				assert.ok(!run.stderr.includes(secret), `plan printed a secret value on stderr ${secret}`);
			}

			const dry = runScript([...validArgv(["--dry-run", "--engine-c", "cccccccccccc", "--no-control", "--out", out])], { env, preload });
			assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
			assert.equal(existsSync(fetchLog), false, "dry-run called fetch");
			assert.match(dry.stdout, /control site disabled/);
			assert.match(dry.stdout, /optional engine-c/);
			assert.equal(existsSync(out), false, "--dry-run created its output directory");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("refuses a customer site and missing pin from the CLI before any env/network access", () => {
		const nonProof = runScript(["--site", "customer-site", ...validArgv().slice(2)]);
		assert.notEqual(nonProof.status, 0);
		assert.match(nonProof.stderr, /REFUSED: refused: site "customer-site" is not a proof- site/);
		assert.doesNotMatch(nonProof.stderr, /CLOUDFLARE_/);

		const argv = validArgv();
		argv.splice(argv.indexOf("--front-b"), 2);
		const missing = runScript(argv);
		assert.notEqual(missing.status, 0);
		assert.match(missing.stderr, /REFUSED: --front-b is required/);
		assert.doesNotMatch(missing.stderr, /CLOUDFLARE_/);
	});
});

describe("stored pin compatibility preflight", () => {
	it("accepts a complete compatible set and only reads the store", async () => {
		const frontA = await frontObjects();
		const frontB = await frontObjects({ modules: { "front/entry.mjs": "export default { render() { return 'b'; } };\n" } });
		const objects = {
			...engineObjects("aaaaaaaaaaaa"),
			...engineObjects("bbbbbbbbbbbb"),
			...frontA.objects,
			...frontB.objects,
		};
		const store = fakeStore(objects);
		const pins = { engineA: "aaaaaaaaaaaa", frontA: frontA.version, engineB: "bbbbbbbbbbbb", frontB: frontB.version, engineC: null };
		const result = await checkPinCompatibility(store, pins);
		assert.deepEqual(Object.keys(result.engines).sort(), ["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
		assert.deepEqual(Object.keys(result.fronts).sort(), [frontA.version, frontB.version].sort());
		assert.deepEqual(store.writes, []);
		assert.ok(!store.reads.includes("current.json"), "preflight must never read the fleet default");
	});

	it("refuses an incompatible engine/front pin combination before any write", async () => {
		const frontA = await frontObjects();
		const frontB = await frontObjects({ contract: "content-v2", modules: { "front/entry.mjs": "export default { render() { return 'v2'; } };\n" } });
		const store = fakeStore({
			...engineObjects("aaaaaaaaaaaa"),
			...engineObjects("bbbbbbbbbbbb"),
			...frontA.objects,
			...frontB.objects,
		});
		await assert.rejects(
			checkPinCompatibility(store, { engineA: "aaaaaaaaaaaa", frontA: frontA.version, engineB: "bbbbbbbbbbbb", frontB: frontB.version, engineC: null }),
			(error) => error instanceof LifecycleRefusal && /incompatible pin combination/.test(error.message) && /content-v2/.test(error.message) && /content-v1/.test(error.message),
		);
		assert.deepEqual(store.writes, []);
	});

	it("refuses a missing stored pin, mismatched front bytes and a missing engine-a empty database", async () => {
		const frontA = await frontObjects();
		const frontB = await frontObjects({ modules: { "front/entry.mjs": "export default { render() { return 'b'; } };\n" } });
		const base = { ...engineObjects("aaaaaaaaaaaa"), ...engineObjects("bbbbbbbbbbbb"), ...frontA.objects, ...frontB.objects };
		const pins = { engineA: "aaaaaaaaaaaa", frontA: frontA.version, engineB: "bbbbbbbbbbbb", frontB: frontB.version, engineC: null };

		const missingFront = { ...base };
		delete missingFront[`fronts/${frontB.version}/manifest.json`];
		await assert.rejects(checkPinCompatibility(fakeStore(missingFront), pins), /pinned release is incomplete: fronts\/.*\/manifest\.json is missing/);

		const badBytes = { ...base, [`fronts/${frontA.version}/modules.json.gz`]: bytes(JSON.stringify({ "front/entry.mjs": "tampered" })) };
		await assert.rejects(checkPinCompatibility(fakeStore(badBytes), pins), /does not match its bytes/);

		const noEmpty = { ...base };
		delete noEmpty["releases/aaaaaaaaaaaa/empty.sql"];
		await assert.rejects(checkPinCompatibility(fakeStore(noEmpty), pins), /missing releases\/aaaaaaaaaaaa\/empty\.sql/);

		const notEmptyFlag = { ...base, ...engineObjects("aaaaaaaaaaaa", { hasEmptyDb: false }) };
		await assert.rejects(checkPinCompatibility(fakeStore(notEmptyFlag), pins), /has no stored empty database/);
	});
});

describe("fleet default current.json guard", () => {
	it("captures digest/version and accepts an identical re-read", async () => {
		const value = plain({ version: "engine-a", front: "front-a" });
		const store = { get: async (key) => (key === "current.json" ? value : null) };
		const before = await captureDefaults(store);
		assert.equal(before.version, "engine-a");
		assert.equal(before.front, "front-a");
		assert.match(before.digest, /^[0-9a-f]{64}$/);
		const after = await assertDefaultsUnchanged(before, store);
		assert.equal(sameDefaults(before, after), true);
		assert.equal(after.digest, before.digest);
	});

	it("throws DefaultsChangedError when current.json changes, is rewritten, or disappears", async () => {
		let value = plain({ version: "engine-a", front: "front-a" });
		const store = { get: async (key) => (key === "current.json" ? value : null) };
		const before = await captureDefaults(store);

		value = plain({ version: "engine-b", front: "front-a" });
		await assert.rejects(assertDefaultsUnchanged(before, store), (error) => {
			assert.ok(error instanceof DefaultsChangedError);
			assert.match(error.message, /engine-a.*engine-b/);
			assert.equal(error.before.version, "engine-a");
			assert.equal(error.after.version, "engine-b");
			return true;
		});

		/* Same parsed values but different bytes is still a changed fleet default. */
		value = new Uint8Array(Buffer.from(JSON.stringify({ version: "engine-a", front: "front-a" }, null, 2), "utf8"));
		await assert.rejects(assertDefaultsUnchanged(before, store), DefaultsChangedError);

		value = null;
		await assert.rejects(assertDefaultsUnchanged(before, store), (error) => error instanceof DefaultsChangedError && /could not be re-read/.test(error.message));
	});

	it("refuses a missing or malformed current.json when capturing", async () => {
		await assert.rejects(captureDefaults({ get: async () => null }), /current\.json is missing/);
		await assert.rejects(captureDefaults({ get: async () => new Uint8Array(Buffer.from("not json")) }), /not valid JSON/);
		await assert.rejects(captureDefaults({ get: async () => plain({ front: "front-a" }) }), /names no engine version/);
	});

	it("stableDigest ignores object key order", () => {
		assert.equal(stableDigest({ a: 1, b: { c: 2, d: [1, 2] } }), stableDigest({ b: { d: [1, 2], c: 2 }, a: 1 }));
		assert.notEqual(stableDigest({ a: 1 }), stableDigest({ a: 2 }));
	});
});

describe("cleanup gates and disposable deletion path", () => {
	it("refuses to delete any non-proof site id before spawning anything", async () => {
		let spawned = 0;
		await assert.rejects(
			deleteProofFixture("customer-site", {
				spawn: () => {
					spawned += 1;
					return { status: 0, stdout: "", stderr: "" };
				},
			}),
			(error) => error instanceof LifecycleRefusal && /refused: cleanup target "customer-site" is not a proof- site/.test(error.message),
		);
		assert.equal(spawned, 0, "cleanup spawned a child for a non-proof id");
	});

	it("deletes only proof-* sites via delete-sites.mjs with an explicit timeout", async () => {
		const calls = [];
		const result = await deleteProofFixture("proof-lifecycle-test", {
			spawn: (command, args, options) => {
				calls.push({ command, args, options });
				return { status: 0, stdout: "proof-lifecycle-test: deleted\n", stderr: "" };
			},
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0].command, process.execPath);
		assert.equal(calls[0].args[0], "--experimental-transform-types");
		assert.match(calls[0].args[1], /packages\/sites\/scripts\/delete-sites\.mjs$/);
		assert.equal(calls[0].args[2], "proof-lifecycle-test");
		assert.equal(calls[0].options.timeout, 300_000);
		assert.equal(result.siteId, "proof-lifecycle-test");
		assert.match(result.output, /deleted/);

		await assert.rejects(
			deleteProofFixture("proof-lifecycle-test", {
				spawn: () => ({ status: 1, stdout: "", stderr: "boom" }),
			}),
			/delete-sites\.mjs for proof-lifecycle-test exited 1: boom/,
		);
	});
});

describe("plan formatting is pure", () => {
	it("formats a plan without reading env or touching the filesystem", () => {
		const options = parseArgs(validArgv(["--out", "/tmp/wh-plan-pure"]));
		const plan = formatPlan(options);
		assert.match(plan, /proof-lifecycle plan: argument validation only; no network\/Cloudflare calls and no file writes/);
		assert.match(plan, /--engine-a=aaaaaaaaaaaa --front-a=111111111111 --engine-b=bbbbbbbbbbbb --front-b=222222222222/);
		assert.ok(plan.includes("environment variables (names only; values are never printed)"));
		assert.ok(!plan.includes(process.env.CLOUDFLARE_API_TOKEN ?? "never-present-secret"));
	});
});
