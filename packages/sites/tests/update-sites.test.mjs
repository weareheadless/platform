/**
 * `update-sites.mjs` is the fleet mechanism for platform EmDash sites (`wh-site-*` Workers).
 * A worker-hosted site runs its own Worker (for example `alaguillotine`) and has no `wh-site-*`
 * Worker; naming it explicitly must skip it, never upload the platform engine to it.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const UPDATE_SITES = join(ROOT, "packages/sites/scripts/update-sites.mjs");

const FAKE_CLOUDFLARE_PRELOAD = `
import { appendFileSync } from "node:fs";

const log = process.env.WH_CF_LOG;
const known = new Set((process.env.WH_KNOWN_WORKERS ?? "").split(",").filter(Boolean));
globalThis.fetch = async (input, init = {}) => {
	const url = typeof input === "string" ? input : input.url;
	const method = (init.method ?? "GET").toUpperCase();
	if (log) appendFileSync(log, method + " " + url + "\\n");
	if (url.includes("/r2/buckets/") && method === "GET") {
		const body = JSON.stringify({ version: "engine-a" });
		return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
	}
	const match = /\\/accounts\\/fixture-account\\/(?:workers\\/dispatch\\/namespaces\\/wh-sites\\/scripts|workers\\/scripts)\\/([^/]+)\\/settings$/.exec(url);
	if (method === "GET" && match) {
		const script = decodeURIComponent(match[1]);
		if (known.has(script)) {
			return new Response(JSON.stringify({ success: true, result: { bindings: [] } }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: "not found" }] }), {
			status: 404,
			headers: { "content-type": "application/json" },
		});
	}
	throw new Error("unexpected Cloudflare call " + method + " " + url);
};
`;

async function runUpdate(root, siteIds, knownWorkers) {
	const preload = join(root, "fake-cf.mjs");
	const logPath = join(root, "cf.log");
	const keyPath = join(root, "signing-key.json");
	await writeFile(preload, FAKE_CLOUDFLARE_PRELOAD);
	await writeFile(keyPath, JSON.stringify({ private: {} }));
	const result = spawnSync(process.execPath, ["--experimental-transform-types", "--import", pathToFileURL(preload).href, UPDATE_SITES, ...siteIds], {
		encoding: "utf8",
		env: {
			...process.env,
			CLOUDFLARE_ACCOUNT_ID: "fixture-account",
			CLOUDFLARE_API_TOKEN: "fixture-token",
			PLATFORM_SIGNING_KEY_FILE: keyPath,
			WH_CF_LOG: logPath,
			WH_KNOWN_WORKERS: knownWorkers.join(","),
		},
	});
	const log = existsSync(logPath) ? await readFile(logPath, "utf8") : "";
	return { ...result, log };
}

describe("update-sites worker-hosted skip", () => {
	it("skips a worker-hosted site named explicitly instead of failing or uploading the platform engine", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-update-sites-"));
		try {
			const run = await runUpdate(root, ["alaguillotine"], ["alaguillotine"]);
			assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
			assert.match(run.stdout, /alaguillotine: skipped \(worker-hosted site/);
			assert.doesNotMatch(run.stdout, /FAILED/);
			assert.doesNotMatch(run.log, /PUT |POST /);
			// It only checked the wh-site-* path and then the site's own Worker path.
			assert.match(run.log, /wh-site-alaguillotine\/settings/);
			assert.match(run.log, /scripts\/alaguillotine\/settings/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("still fails an unknown site id that has neither a platform nor its own Worker", async () => {
		const root = await mkdtemp(join(tmpdir(), "wh-update-sites-"));
		try {
			const run = await runUpdate(root, ["nope"], []);
			assert.equal(run.status, 1);
			assert.match(run.stdout, /nope: FAILED no Worker/);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
