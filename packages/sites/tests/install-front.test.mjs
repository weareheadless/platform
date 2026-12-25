/**
 * `install-front.mjs` changes one site's public front and nothing else.
 *
 * The script is given a release bucket and a Cloudflare client of the shape the real ones have:
 * every call either one of them records is a fact about what an install did. The store below has
 * no `put` that succeeds — a front-only install writes nothing to the bucket — and the client
 * records every request, so "one Worker, one site" is asserted on the calls that were made rather
 * than on how the flags were parsed.
 *
 *   node --experimental-transform-types --test tests/
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import { installFront } from "../scripts/install-front.mjs";
import { CloudflareError } from "../src/cloudflare.ts";
import { packageFront } from "../src/front-artifact.ts";
import { frontFingerprint } from "../src/release.ts";

const SITE = "alpha";
const SCRIPT = `wh-site-${SITE}`;
const NAMESPACE = "wh-sites";
const DATABASE = "db-alpha";
const SETTINGS_PATH = `/workers/dispatch/namespaces/${NAMESPACE}/scripts/${SCRIPT}/settings`;
const SCRIPT_PATH = `/workers/dispatch/namespaces/${NAMESPACE}/scripts/${SCRIPT}`;

const decoder = new TextDecoder();
const bytes = (text) => new Uint8Array(gzipSync(Buffer.from(text, "utf8")));
const plain = (value) => new Uint8Array(Buffer.from(JSON.stringify(value), "utf8"));

/** An engine release in the store's layout: its manifest and its modules, nothing else. */
function engineObjects(version, contracts) {
	const manifest = {
		version,
		createdAt: "2026-12-14T00:00:00.000Z",
		mainModule: "index.mjs",
		compatibilityDate: "2026-01-01",
		compatibilityFlags: [],
		crons: [],
		exports: {},
		headers: null,
		assets: {},
		hasEmptyDb: false,
		contracts,
	};
	return {
		[`releases/${version}/manifest.json`]: plain(manifest),
		[`releases/${version}/modules.json.gz`]: bytes(JSON.stringify({ "index.mjs": "export default { fetch() {} };\n" })),
	};
}

/**
 * A front as `storeFront` leaves it: `fronts/<version>/manifest.json` beside its modules. The
 * version is normally the fingerprint of those bytes; `namedAs` is how a test makes the store
 * hold bytes that do not belong to the version they are filed under.
 */
async function frontObjects({ contract = "content-v1", modules = { "front/entry.mjs": "export default { render() {} };\n" }, namedAs } = {}) {
	const assets = { "/_front/app.css": { hash: "a".repeat(32), size: 12, contentType: "text/css" } };
	const fingerprint = await frontFingerprint(modules, assets);
	const version = namedAs ?? fingerprint;
	const manifest = { version, createdAt: "2026-12-14T00:00:00.000Z", contract, assets, designs: {} };
	return { version, fingerprint, objects: { [`fronts/${version}/manifest.json`]: plain(manifest), [`fronts/${version}/modules.json.gz`]: bytes(JSON.stringify(modules)) } };
}

/** The release bucket: reads are recorded, and every write is a failure the test should see. */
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
			throw new Error(`an install wrote ${key} to the release bucket`);
		},
	};
}

/**
 * The Cloudflare client, answering only what an install may ask for and recording everything.
 * A GET of the site's settings answers with the engine and front bindings the Worker carries.
 */
function fakeCloudflare({ site = SITE, engine, front, worker = true, database = true }) {
	const calls = [];
	const assets = [];
	const script = `wh-site-${site}`;
	const settings = `/workers/dispatch/namespaces/${NAMESPACE}/scripts/${script}/settings`;
	const call = async (method, path, body) => {
		calls.push({ method, path, body });
		if (method === "GET" && path === settings) {
			if (!worker) throw new CloudflareError(`GET ${path} → 404: script not found`, 404, []);
			return {
				bindings: [
					{ name: "ENGINE_VERSION", type: "plain_text", text: engine },
					{ name: "FRONT_VERSION", type: "plain_text", text: front },
				],
			};
		}
		if (method === "GET" && path.startsWith("/d1/database?")) {
			return database ? [{ uuid: DATABASE, name: script }] : [];
		}
		if (method === "POST" && path === `${settings.slice(0, -"/settings".length)}/assets-upload-session`) return { jwt: "completion-jwt", buckets: [] };
		if (method === "PUT" && path === settings.slice(0, -"/settings".length)) return { id: script };
		throw new Error(`an install called ${method} ${path}, which a front-only install never does`);
	};
	return {
		calls,
		assets,
		call,
		async withJwt(path) {
			assets.push(path);
			throw new Error(`an install uploaded an asset: ${path}`);
		},
	};
}

const recording = () => {
	const lines = [];
	return { lines, log: (line) => lines.push(line) };
};

/**
 * A child-process fetch replacement for `release-front.mjs`: an in-memory R2 bucket, seeded from
 * a JSON file of base64 objects, with every GET/PUT key logged to a file. Nothing reaches the
 * network, so the CLI's real store path can be run offline.
 */
const FAKE_R2_PRELOAD = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const log = process.env.WH_R2_FAKE_LOG;
const seed = process.env.WH_R2_FAKE_OBJECTS;
const objects = new Map(seed && existsSync(seed) ? Object.entries(JSON.parse(readFileSync(seed, "utf8"))) : []);
const prefix = "/r2/buckets/wh-site-releases/objects/";

globalThis.fetch = async (input, init = {}) => {
	const url = typeof input === "string" ? input : input.url;
	const method = (init.method ?? "GET").toUpperCase();
	const at = url.indexOf(prefix);
	if (at >= 0) {
		const key = decodeURIComponent(url.slice(at + prefix.length));
		if (log) appendFileSync(log, method + " " + key + "\\n");
		if (method === "GET") {
			const value = objects.get(key);
			if (value === undefined) return new Response("not found", { status: 404 });
			return new Response(Buffer.from(value, "base64"), { status: 200, headers: { "content-type": "application/octet-stream" } });
		}
		if (method === "PUT") {
			const body = init.body;
			const bytes = typeof body === "string" ? Buffer.from(body) : Buffer.isBuffer(body) ? body : Buffer.from(body);
			objects.set(key, bytes.toString("base64"));
			return new Response(JSON.stringify({ success: true, result: null }), { status: 200, headers: { "content-type": "application/json" } });
		}
	}
	if (url.includes("/r2/buckets") && method === "POST") {
		return new Response(JSON.stringify({ success: false, errors: [{ code: 10004, message: "bucket exists" }] }), { status: 409, headers: { "content-type": "application/json" } });
	}
	throw new Error("unexpected fetch " + method + " " + url);
};
`;

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const RELEASE_FRONT = join(ROOT, "packages/sites/scripts/release-front.mjs");
const CLI_SOURCE = { repo: "weareheadless/site-fixture", sha: "a".repeat(40), tree: "b".repeat(40) };
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

/** Write a packaged build artifact in the layout `release-front.mjs --from` reads. */
async function writeArtifact(root, source = CLI_SOURCE) {
	const dist = join(root, "dist");
	await mkdir(join(dist, "server"), { recursive: true });
	await mkdir(join(dist, "client", "_front"), { recursive: true });
	await writeFile(join(dist, "server", "entry.mjs"), "export default { fetch() { return new Response('ok'); } };\n");
	await writeFile(join(dist, "client", "_front", "app.css"), ".a{color:red}\n");
	await writeFile(join(dist, "content-contract.txt"), "content-v1\n");
	await writeFile(join(dist, "site-standard.txt"), "1\n");
	const packaged = await packageFront({ dist, source });
	const artifact = join(root, "artifact");
	await mkdir(join(artifact, "assets"), { recursive: true });
	await writeFile(join(artifact, "manifest.json"), JSON.stringify(packaged.manifest, null, 2));
	await writeFile(join(artifact, "modules.json.gz"), gzipSync(Buffer.from(JSON.stringify(packaged.modules), "utf8")));
	for (const asset of Object.values(packaged.assets)) {
		await writeFile(join(artifact, "assets", asset.hash), await readFile(asset.file));
	}
	return { artifact, packaged };
}

function r2Seed() {
	return {
		"current.json": b64(JSON.stringify({ version: "engine-a", front: "000000000000" })),
		"releases/engine-a/manifest.json": b64(JSON.stringify({ version: "engine-a", contracts: ["content-v1"] })),
		"releases/engine-a/modules.json.gz": new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ "index.mjs": "export default { fetch() {} };\n" }), "utf8"))).toString("base64"),
	};
}

async function runReleaseFront(root, args, seed = r2Seed()) {
	const preload = join(root, "fake-r2.mjs");
	const seedPath = join(root, "seed.json");
	const logPath = join(root, "r2.log");
	await writeFile(preload, FAKE_R2_PRELOAD);
	await writeFile(seedPath, JSON.stringify(seed));
	if (existsSync(logPath)) await writeFile(logPath, "");
	const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, RELEASE_FRONT, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			CLOUDFLARE_ACCOUNT_ID: "fixture-account",
			CLOUDFLARE_API_TOKEN: "fixture-token",
			WH_R2_FAKE_OBJECTS: seedPath,
			WH_R2_FAKE_LOG: logPath,
		},
	});
	const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
	return { ...result, log };
}

describe("release-front CLI", () => {
	it("stores without promoting by default, even when the store holds a complete compatible pair", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-release-front-"));
		try {
			const { artifact, packaged } = await writeArtifact(root);
			const run = await runReleaseFront(root, [
				"--from",
				artifact,
				"--repo",
				CLI_SOURCE.repo,
				"--sha",
				CLI_SOURCE.sha,
				"--tree",
				CLI_SOURCE.tree,
			]);
			assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
			assert.match(run.stdout, /stored without promotion/);
			assert.match(run.stdout, new RegExp(`FRONT=${packaged.version}`));
			assert.match(run.log, new RegExp(`^PUT fronts/${packaged.version}/manifest\\.json$`, "m"));
			assert.doesNotMatch(run.log, /^PUT current\.json$/m);
			assert.doesNotMatch(run.log, /^GET current\.json$/m);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("promotes only with an explicit --promote against a complete compatible pair", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-release-front-"));
		try {
			const { artifact, packaged } = await writeArtifact(root);
			const run = await runReleaseFront(root, [
				"--from",
				artifact,
				"--promote",
				"--repo",
				CLI_SOURCE.repo,
				"--sha",
				CLI_SOURCE.sha,
				"--tree",
				CLI_SOURCE.tree,
			]);
			assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
			assert.match(run.stdout, new RegExp(`promoted: new sites now get front ${packaged.version}`));
			assert.match(run.log, /^PUT current\.json$/m);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("refuses --promote with --site before reading the artifact or the store", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-release-front-"));
		try {
			const { artifact } = await writeArtifact(root);
			const run = await runReleaseFront(root, [
				"--from",
				artifact,
				"--site",
				"alpha",
				"--promote",
				"--repo",
				CLI_SOURCE.repo,
				"--sha",
				CLI_SOURCE.sha,
				"--tree",
				CLI_SOURCE.tree,
			]);
			assert.notEqual(run.status, 0);
			assert.match(`${run.stdout}${run.stderr}`, /--promote and --site alpha contradict each other/);
			assert.doesNotMatch(`${run.stdout}${run.stderr}`, /CLOUDFLARE_ACCOUNT_ID/);
			assert.equal(run.log, "");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("refuses --promote when the store has no complete compatible pair", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-release-front-"));
		try {
			const { artifact } = await writeArtifact(root);
			const run = await runReleaseFront(
				root,
				["--from", artifact, "--promote", "--repo", CLI_SOURCE.repo, "--sha", CLI_SOURCE.sha, "--tree", CLI_SOURCE.tree],
				{},
			);
			assert.notEqual(run.status, 0);
			assert.match(`${run.stdout}${run.stderr}`, /current\.json is missing/);
			assert.doesNotMatch(run.log, /^PUT current\.json$/m);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("install-front", () => {
	it("installs one front on one site, with the engine that site already runs", async () => {
		const engine = "ffedbf761b99";
		const front = await frontObjects();
		const store = fakeStore({ ...engineObjects(engine, ["content-v1"]), ...front.objects });
		const cf = fakeCloudflare({ engine, front: "000000000000" });
		const { lines, log } = recording();

		const result = await installFront({ store, cf, site: SITE, front: front.version, log });

		/* One Worker, one site: the only script requests in the whole install are this site's. */
		const scriptCalls = cf.calls.filter((entry) => entry.path.includes("/scripts/"));
		assert.deepEqual(
			scriptCalls.filter((entry) => entry.method === "GET").map((entry) => entry.path),
			[SETTINGS_PATH, SETTINGS_PATH, SETTINGS_PATH],
			"the install reads only this site's Worker: its placement, its engine, its current front",
		);
		assert.deepEqual(
			scriptCalls.filter((entry) => entry.method !== "GET").map((entry) => `${entry.method} ${entry.path}`),
			[`POST ${SCRIPT_PATH}/assets-upload-session`, `PUT ${SCRIPT_PATH}`],
		);
		assert.equal(cf.calls.filter((entry) => entry.method === "PUT").length, 1, "exactly one upload");
		assert.ok(
			cf.calls.every((entry) => !/wh-site-(?!alpha)/.test(entry.path)),
			"no call names another site's Worker",
		);
		assert.ok(cf.calls.every((entry) => !entry.path.includes("/d1/database/") || entry.path.startsWith("/d1/database?")), "no database was created, imported or exported");

		/* The composed Worker carries the site's own engine and the requested front, not the default. */
		const upload = cf.calls.find((entry) => entry.method === "PUT");
		const metadata = JSON.parse(upload.body.get("metadata"));
		const binding = (name) => metadata.bindings.find((item) => item.name === name)?.text;
		assert.equal(binding("ENGINE_VERSION"), engine);
		assert.equal(binding("FRONT_VERSION"), front.version);
		assert.equal(metadata.bindings.find((item) => item.name === "DB").id, DATABASE);
		assert.deepEqual(metadata.bindings.find((item) => item.name === "INTEGRATIONS"), {
			name: "INTEGRATIONS",
			type: "service",
			service: "wh-integrations",
		});
		assert.deepEqual(metadata.bindings.find((item) => item.name === "FX"), {
			name: "FX",
			type: "service",
			service: "fx-rates",
		});
		assert.deepEqual(metadata.tags, [`site:${SITE}`, `engine:${engine}`, `front:${front.version}`]);

		/* Nothing written, nothing else read: current.json is the default, and this site is not it. */
		assert.deepEqual(store.writes, []);
		assert.ok(!store.reads.includes("current.json"), "the default engine and front were never read");
		assert.deepEqual(cf.assets, []);

		assert.deepEqual(result, { site: SITE, engine, from: "000000000000", front: front.version });
		assert.equal(lines.length, 1, "one line of what it did");
		assert.match(lines[0], new RegExp(`^${SITE}: engine ${engine} \\(unchanged\\), front 000000000000 → ${front.version}$`));
	});

	it("refuses an installed engine that cannot serve the front's contract, naming both versions", async () => {
		const front = await frontObjects({ contract: "content-v2" });
		const store = fakeStore({ ...engineObjects("ffedbf761b99", ["content-v1"]), ...front.objects });
		const cf = fakeCloudflare({ engine: "ffedbf761b99", front: "000000000000" });

		await assert.rejects(installFront({ store, cf, site: SITE, front: front.version }), (error) => {
			assert.match(error.message, new RegExp(`front ${front.version} reads content-v2`));
			assert.match(error.message, /engine ffedbf761b99 serves content-v1/);
			return true;
		});
		assert.deepEqual(cf.calls.filter((entry) => entry.method !== "GET"), [], "nothing was uploaded");
		assert.deepEqual(store.writes, []);
	});

	it("refuses a stored front whose bytes do not match the version they are filed under", async () => {
		const front = await frontObjects({ namedAs: "0123456789ab" });
		const store = fakeStore({ ...engineObjects("ffedbf761b99", ["content-v1"]), ...front.objects });
		const cf = fakeCloudflare({ engine: "ffedbf761b99", front: "000000000000" });

		await assert.rejects(installFront({ store, cf, site: SITE, front: "0123456789ab" }), (error) => {
			assert.equal(error.name, "InstallRefusal");
			assert.match(error.message, new RegExp(`front 0123456789ab does not match its bytes \\(${front.fingerprint}\\)`));
			return true;
		});
		assert.deepEqual(cf.calls.filter((entry) => entry.method !== "GET"), [], "nothing was uploaded");
		assert.deepEqual(store.writes, []);
	});

	it("has no code path that uploads more than the one named site", async () => {
		const engine = "ffedbf761b99";
		for (const site of ["alpha", "beta"]) {
			const front = await frontObjects();
			const store = fakeStore({ ...engineObjects(engine, ["content-v1"]), ...front.objects });
			const cf = fakeCloudflare({ site, engine, front: "000000000000" });
			await installFront({ store, cf, site, front: front.version, log: () => {} });

			const paths = cf.calls.map((entry) => entry.path);
			const own = (path) => path.includes(`/wh-site-${site}`) || path.includes(`name=wh-site-${site}&`);
			assert.ok(
				paths.every(own),
				`installing ${site} touched no other site: ${paths.filter((path) => !own(path)).join(", ")}`,
			);
			assert.equal(cf.calls.filter((entry) => entry.method === "PUT").length, 1, "one upload per install");
			assert.ok(cf.calls.every((entry) => !/\/workers\/scripts|listSites|\/dispatch\/namespaces\/wh-sites\/scripts$/.test(entry.path)), "no fleet listing and no account-level Worker");
		}
	});
});
