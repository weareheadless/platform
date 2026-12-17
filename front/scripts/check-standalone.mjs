#!/usr/bin/env node
/**
 * Prove the front is a standalone repository, and that its development content reader is
 * development only.
 *
 *   npm run check:standalone
 *
 * Three runs, all with plain PASS/FAIL lines and a non-zero exit if anything fails:
 *
 * 1. `npm run build` with WH_REVIEW_SNAPSHOT unset. The built server modules must contain
 *    neither the fixture marker nor the development reader's module id: a production front can
 *    never carry a content reader, and packages/sites/scripts/release-front.mjs refuses one too.
 * 2. `astro dev` with WH_REVIEW_SNAPSHOT pointing at a synthetic snapshot written to a temporary
 *    directory outside this repository. The home page must render that snapshot's own words, an
 *    unknown route must answer 404, and Vite's module URL for the reader must answer 404 as well
 *    (it would otherwise hand the whole snapshot to the browser). With a `.review/content.json`
 *    written inside the server's own root — where a review's content really is — the same server
 *    must refuse `/.review/content.json`, `/.env`, `/.git/config` and `/node_modules/...` with 404
 *    and no body, and still serve `/`. A review is the owner's unpublished words, and this process
 *    is the only thing between that file and an HTTP client. The one `node_modules` path the
 *    browser is meant to fetch — Vite's pre-bundled dependency output, `/node_modules/.vite/deps/…`,
 *    which a design's motion imports resolve to — is allowed by the same rule, and is asserted as a
 *    rule here rather than over HTTP because Vite serves it only once its dependency cache is warm.
 *    The port is checked free after it is stopped, so a refused request cannot come from a server
 *    still listening.
 * 3. `astro dev` with WH_REVIEW_SNAPSHOT pointing at a path that does not exist yet, which is
 *    the workspace's real order: it starts the server during prepare and freezes the review's
 *    content afterwards. The first request must answer 500 carrying the reader's sentence and
 *    naming that the file is not there (ENOENT); once the fixture is written to that path, the
 *    server must pick it up on its own and answer 200 with the fixture's own words.
 * 4. The same, with the snapshot's whole parent directory missing: a fresh checkout has no
 *    `.review` directory, and the watcher must arm on the nearest existing ancestor rather than
 *    give up, or the first content write is never noticed.
 *
 * Each dev server runs in its own process group and is stopped here on success and on failure,
 * so this leaves no orphan behind. Nothing here touches a real site: the fixtures are synthetic.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { refusesDevRequest } from "../src/kit/dev-content.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
/** The dev reader's inlined snapshot marker and module id (src/kit/dev-content.ts). */
const MARKER = "WH_DEV_FIXTURE_MARKER";
const VIRTUAL = "virtual:wh-review-content";
const START_TIMEOUT_MS = 180_000;

let failed = 0;
const pass = (ok, message) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${message}`);
	if (!ok) failed += 1;
	return ok;
};
const info = (message) => console.log(`INFO ${message}`);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ── the dev server's process group: stopped on success and on failure ─────────────────────── */

let child = null;
let stopped = false;

/* Private files this check writes inside the served root (a review's content, a `.env`), removed on
   success, on failure and on a signal: they must never outlive the run in the repository. */
let privateFiles = [];
function cleanPrivate() {
	for (const path of privateFiles) {
		try {
			rmSync(path, { recursive: true, force: true });
		} catch {}
	}
}

function stopChild() {
	if (stopped || !child?.pid || child.exitCode !== null) return;
	stopped = true;
	try {
		process.kill(-child.pid, "SIGTERM");
	} catch {}
}

process.on("exit", stopChild);
process.on("exit", cleanPrivate);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
	process.on(signal, () => {
		stopChild();
		process.exit(1);
	});
}

/** Whether the whole process group is gone; SIGKILL after a grace period. */
async function groupGone(pid, graceMs = 10_000) {
	const end = Date.now() + graceMs;
	while (Date.now() < end) {
		try {
			process.kill(-pid, 0);
		} catch {
			return true;
		}
		await delay(100);
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {}
	await delay(500);
	try {
		process.kill(-pid, 0);
		return false;
	} catch {
		return true;
	}
}

/* ── helpers ───────────────────────────────────────────────────────────────────────────────── */

function run(command, args, env) {
	return new Promise((resolve) => {
		const started = Date.now();
		const proc = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		proc.stdout.on("data", (chunk) => (output += chunk));
		proc.stderr.on("data", (chunk) => (output += chunk));
		proc.on("error", (error) => resolve({ code: -1, output: `${output}\n${error.message}`, ms: Date.now() - started }));
		proc.on("close", (code) => resolve({ code: code ?? -1, output, ms: Date.now() - started }));
	});
}

function files(dir, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files(path, out);
		else out.push(path);
	}
	return out;
}

/** Every file under `dir`, sorted, hashed together: the bytes one build produced, as one value. */
function treeHash(dir) {
	const digest = createHash("sha256");
	for (const path of files(dir).sort()) {
		digest.update(path.slice(dir.length));
		digest.update(readFileSync(path));
	}
	return digest.digest("hex");
}

function freePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

/** Whether nothing is listening on a loopback port: the port can be bound again. */
function portFree(port) {
	return new Promise((resolve) => {
		const server = createServer();
		server.unref();
		server.on("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});
}

async function get(url) {
	const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
	const body = await response.text();
	return { status: response.status, body };
}

/* ── the dev server: started per run, always stopped ──────────────────────────────────────── */

/** Start `astro dev` with a snapshot path and return its origin; `stopDev()` ends it. */
async function startDev(snapshotPath) {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const astro = join(root, "node_modules", ".bin", "astro");
	stopped = false;
	child = spawn(astro, ["dev", "--host", "127.0.0.1", "--port", String(port), "--ignore-lock"], {
		cwd: root,
		env: { ...process.env, WH_REVIEW_SNAPSHOT: snapshotPath },
		detached: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const state = { output: "" };
	child.stdout.on("data", (chunk) => (state.output += chunk));
	child.stderr.on("data", (chunk) => (state.output += chunk));
	return { origin, state, port };
}

async function stopDev() {
	const pid = child?.pid ?? null;
	stopChild();
	const gone = pid ? await groupGone(pid) : true;
	child = null;
	stopped = false;
	return { pid, gone };
}

/** The first answer to a real page request, whatever its status: a 500 still means it is up. */
async function waitForServer(origin, timeoutMs = START_TIMEOUT_MS) {
	const startedAt = Date.now();
	while (Date.now() - startedAt < timeoutMs) {
		try {
			return { ...(await get(`${origin}/`)), ms: Date.now() - startedAt };
		} catch {
			await delay(500);
		}
	}
	return null;
}

/** Poll a real page request until `accept` takes it, or the deadline passes. */
async function waitForPage(origin, accept, timeoutMs) {
	const startedAt = Date.now();
	let page = null;
	while (Date.now() - startedAt < timeoutMs) {
		try {
			page = await get(`${origin}/`);
			if (accept(page)) break;
		} catch {}
		await delay(250);
	}
	return { page, ms: Date.now() - startedAt };
}

/** The synthetic review snapshot: the shapes the frozen contract answers, and nothing real. */
const SUBHEADLINE = "Served from a synthetic review snapshot.";
/** The same snapshot written to the path a running server was already told to read. */
const LATE_SUBHEADLINE = "Written after the dev server had already started.";
/** The same snapshot written under a directory that did not exist when the server started. */
const MISSING_SUBHEADLINE = "Written under a directory that did not exist yet.";

const snapshotFor = (subheadline) => ({
	settings: { title: "Standalone Check", tagline: "A synthetic review snapshot", seo: { titleSeparator: "·" }, theme: "studio" },
	menus: {
		primary: {
			name: "primary",
			label: "Primary",
			items: [
				{ id: "m1", label: "Home", url: "/" },
				{ id: "m2", label: "Blog", url: "/blog" },
			],
		},
		footer: { name: "footer", label: "Footer", items: [{ id: "f1", label: "Contact", url: "/contact" }] },
	},
	entries: {
		pages: [
			{
				id: "pg_home",
				data: {
					slug: "home",
					title: "Standalone home",
					published_at: "2026-01-01T00:00:00.000Z",
					content: [{ _type: "marketing_hero", _version: 1, _key: "k1", headline: "Standalone home", subheadline }],
				},
			},
		],
		posts: [
			{
				id: "bl_1",
				data: {
					slug: "first-post",
					title: "First post",
					published_at: "2026-02-01T00:00:00.000Z",
					content: [{ _type: "marketing_hero", _version: 1, _key: "k2", headline: "First post" }],
				},
			},
		],
	},
});

const snapshot = snapshotFor(SUBHEADLINE);

/* ── 1. the production build has no reader ─────────────────────────────────────────────────── */

// Share a fresh server-island encryption key only between this check's two builds.
const buildEnv = { ...process.env, ASTRO_KEY: randomBytes(32).toString("base64") };
delete buildEnv.WH_REVIEW_SNAPSHOT;

info("build: npm run build with WH_REVIEW_SNAPSHOT unset");
const build = await run("npm", ["run", "build"], buildEnv);
const built = pass(build.code === 0, `build: npm run build exited ${build.code} in ${seconds(build.ms)}`);
if (!built) info(build.output.split("\n").slice(-25).join("\n"));

const serverDir = join(root, "dist", "server");
const modules = files(serverDir).filter((path) => !path.endsWith(".map") && /\.(mjs|js|cjs)$/.test(path));
const sources = modules.map((path) => ({ path, text: readFileSync(path, "utf8") }));
pass(modules.length > 0, `build: ${modules.length} server modules to scan under dist/server`);
const firstTree = treeHash(join(root, "dist"));
info(`build: this build's tree ${firstTree.slice(0, 16)}`);
for (const needle of [MARKER, VIRTUAL]) {
	const hits = sources.filter((file) => file.text.includes(needle)).map((file) => file.path.slice(root.length));
	pass(hits.length === 0, `build: no ${needle} in dist/server${hits.length ? ` (found in ${hits.slice(0, 3).join(", ")})` : ""}`);
}

/* ── 2. development reads the review snapshot, and never serves it ─────────────────────────── */

const fixtureDir = mkdtempSync(join(tmpdir(), "wh-standalone-"));
const fixturePath = join(fixtureDir, "review-snapshot.json");
mkdirSync(fixtureDir, { recursive: true });
writeFileSync(fixturePath, `${JSON.stringify(snapshot, null, 2)}\n`);
info(`dev: synthetic fixture at ${fixturePath} (outside the repository)`);

/* The review's content, where a real review keeps it: `.review/content.json` inside the root the
   dev server is serving. A recognizable string, because the check is that no request can read it. */
const REVIEW_ONLY = "REVIEW-ONLY-CONTENT-THAT-NO-REQUEST-MAY-READ";
const reviewDir = join(root, ".review");
const reviewFile = join(reviewDir, "content.json");
const dotEnv = join(root, ".env");
privateFiles = [reviewDir, dotEnv];
writeFileSync(dotEnv, `# written by check-standalone.mjs; removed when it ends\nWH_REVIEW_SNAPSHOT=${fixturePath}\n`);
mkdirSync(reviewDir, { recursive: true });
writeFileSync(reviewFile, `${JSON.stringify({ digest: "a".repeat(64), content: { settings: { title: REVIEW_ONLY }, menus: {}, entries: {} } }, null, 2)}\n`);
info(`dev: review content and .env written inside the server's own root (${root})`);

const dev = await startDev(fixturePath);
try {
	const home = await waitForServer(dev.origin);
	if (!home) {
		pass(false, `dev: no answer from astro dev within ${seconds(START_TIMEOUT_MS)}`);
		info(dev.state.output.split("\n").slice(-25).join("\n"));
	} else {
		info(`dev: astro dev first request answered after ${seconds(home.ms)} (${home.ms} ms)`);
		pass(home.status === 200, `dev: GET / answered ${home.status} in ${seconds(home.ms)}`);
		pass(home.body.includes(SUBHEADLINE), "dev: GET / carries the snapshot's own words");
		const missing = await get(`${dev.origin}/no-such-route-for-the-standalone-check`);
		pass(missing.status === 404, `dev: GET /no-such-route-for-the-standalone-check answered ${missing.status}`);
		for (const url of [`/@id/__x00__${VIRTUAL}`, `/@id/${VIRTUAL}`]) {
			const leaked = await get(`${dev.origin}${url}`);
			const clean = leaked.status === 404 && !leaked.body.includes(SUBHEADLINE);
			pass(clean, `dev: GET ${url} answered ${leaked.status}${clean ? "" : " and exposed the snapshot"}`);
		}

		/* The review is on disk in this server's root; no request may read it, and none may read the
		   checkout's own private files either. 404 with no body: not the file, and not a sentence
		   saying whether it is there. */
		for (const url of ["/.review/content.json", "/.env", "/.git/config", "/node_modules/astro/package.json"]) {
			const refused = await get(`${dev.origin}${url}`);
			const clean = refused.status === 404 && refused.body === "";
			pass(clean, `dev: GET ${url} answered ${refused.status} with ${refused.body.length} bytes${clean ? "" : `, expected 404 and no body`}`);
			pass(!refused.body.includes(REVIEW_ONLY), `dev: GET ${url} carries none of the review's words`);
		}

		/* The one path under a `node_modules` segment (and a dot-led one) the browser is meant to
		   fetch: Vite's pre-bundled dependency output, which `gsap`/`lenis` imports resolve to. It
		   is generated code, not the snapshot, so the middleware allows exactly it — and the
		   review's own content stays refused. Asserted as the rule the middleware applies, because
		   the file exists only once Vite's dependency cache is warm. */
		for (const url of ["/node_modules/.vite/deps/gsap.js", "/node_modules/.vite/deps/lenis.js"]) {
			pass(refusesDevRequest(url) === false, `dev: the guard does not refuse Vite's ${url}`);
		}
		pass(refusesDevRequest("/.review/content.json") === true, "dev: the guard still refuses /.review/content.json as a rule");
		pass(refusesDevRequest("/.well-known/security.txt") === false, "dev: the guard lets a site's own .well-known file through");
		pass(refusesDevRequest("/node_modules/astro/package.json") === true, "dev: the guard still refuses /node_modules/astro/package.json as a rule");
	}
} finally {
	const end = await stopDev();
	pass(end.gone, `dev: astro dev process group ${end.pid ?? "?"} stopped, no orphan left`);
	pass(await portFree(dev.port), `dev: port ${dev.port} is free after the server stopped`);
	rmSync(reviewDir, { recursive: true, force: true });
	rmSync(dotEnv, { force: true });
}

/* ── 3. a snapshot written after the server started is picked up ─────────────────────────────── */

const lateDir = mkdtempSync(join(tmpdir(), "wh-standalone-late-"));
const latePath = join(lateDir, "review-snapshot.json");
info(`late: WH_REVIEW_SNAPSHOT=${latePath} does not exist yet (the workspace writes it after prepare)`);

const late = await startDev(latePath);
try {
	const before = await waitForServer(late.origin);
	if (!before) {
		pass(false, `late: no answer from astro dev within ${seconds(START_TIMEOUT_MS)}`);
		info(late.state.output.split("\n").slice(-25).join("\n"));
	} else {
		pass(before.status === 500, `late: GET / with no snapshot yet answered ${before.status}`);
		const sentence = before.body.includes("The development content reader cannot read the review snapshot");
		pass(sentence, "late: the answer carries the development reader's sentence");
		pass(before.body.includes(latePath) && before.body.includes("ENOENT"), "late: the sentence names the path and that it does not exist yet (ENOENT)");
		pass(!/\bat [\w./<>-]+:\d+:\d+/.test(before.body), "late: the answer is the sentence, with no stack frames behind it");

		writeFileSync(latePath, `${JSON.stringify(snapshotFor(LATE_SUBHEADLINE), null, 2)}\n`);
		const writtenAt = Date.now();
		const picked = await waitForPage(late.origin, (page) => page.status === 200 && page.body.includes(LATE_SUBHEADLINE), 30_000);
		const pickupMs = Date.now() - writtenAt;
		pass(picked.page?.status === 200, `late: GET / answered ${picked.page?.status ?? "nothing"} after the fixture appeared (${pickupMs} ms after it was written)`);
		pass(!!picked.page?.body.includes(LATE_SUBHEADLINE), `late: the page after pickup carries the new fixture's own words, picked up in ${seconds(pickupMs)} (${pickupMs} ms)`);
		if (picked.page?.status !== 200 || !picked.page?.body.includes(LATE_SUBHEADLINE)) info(late.state.output.split("\n").slice(-25).join("\n"));
	}
} finally {
	const end = await stopDev();
	pass(end.gone, `late: astro dev process group ${end.pid ?? "?"} stopped, no orphan left`);
}

/* ── 4. a snapshot under a directory that does not exist is picked up ───────────────────────── */

const missingRoot = mkdtempSync(join(tmpdir(), "wh-standalone-missing-"));
const missingDir = join(missingRoot, "not-created-yet");
const missingPath = join(missingDir, "review-snapshot.json");
info(`missing: WH_REVIEW_SNAPSHOT=${missingPath}, whose directory does not exist (a fresh checkout)`);

const missing = await startDev(missingPath);
try {
	const before = await waitForServer(missing.origin);
	if (!before) {
		pass(false, `missing: no answer from astro dev within ${seconds(START_TIMEOUT_MS)}`);
		info(missing.state.output.split("\n").slice(-25).join("\n"));
	} else {
		pass(before.status === 500, `missing: GET / with no snapshot and no directory answered ${before.status}`);
		const sentence = before.body.includes("The development content reader cannot read the review snapshot");
		pass(sentence, "missing: the answer carries the development reader's sentence");
		pass(before.body.includes(missingPath) && before.body.includes("ENOENT"), "missing: the sentence names the path and that it is not there (ENOENT)");

		mkdirSync(missingDir, { recursive: true });
		writeFileSync(missingPath, `${JSON.stringify(snapshotFor(MISSING_SUBHEADLINE), null, 2)}\n`);
		const writtenAt = Date.now();
		const picked = await waitForPage(missing.origin, (page) => page.status === 200 && page.body.includes(MISSING_SUBHEADLINE), 30_000);
		const pickupMs = Date.now() - writtenAt;
		pass(picked.page?.status === 200, `missing: GET / answered ${picked.page?.status ?? "nothing"} after the directory and fixture appeared (${pickupMs} ms after it was written)`);
		pass(!!picked.page?.body.includes(MISSING_SUBHEADLINE), `missing: the page after pickup carries the new fixture's own words, picked up in ${seconds(pickupMs)} (${pickupMs} ms)`);
		if (picked.page?.status !== 200 || !picked.page?.body.includes(MISSING_SUBHEADLINE)) info(missing.state.output.split("\n").slice(-25).join("\n"));
	}
} finally {
	const end = await stopDev();
	pass(end.gone, `missing: astro dev process group ${end.pid ?? "?"} stopped, no orphan left`);
}

/* ── 5. the same source builds the same bytes ─────────────────────────────────────────────── */

/* Check repeatability with identical inputs. Release provenance must come from the build job. */
info("rebuild: same source, a second time");
const rebuild = await run("npm", ["run", "build"], buildEnv);
const rebuiltOk = pass(rebuild.code === 0, `rebuild: npm run build exited ${rebuild.code} in ${seconds(rebuild.ms)}`);
if (!rebuiltOk) info(rebuild.output.split("\n").slice(-25).join("\n"));
const secondTree = treeHash(join(root, "dist"));
pass(
	secondTree === firstTree,
	`rebuild: tree hashes with identical inputs: ${firstTree.slice(0, 16)} / ${secondTree.slice(0, 16)}`,
);

console.log(`standalone check: ${failed === 0 ? "all PASS" : `${failed} FAIL`}`);
process.exit(failed === 0 ? 0 : 1);
