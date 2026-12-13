#!/usr/bin/env node
/**
 * Prove the front is a standalone repository, and that its development content reader is
 * development only.
 *
 *   npm run check:standalone
 *
 * Two runs, both with plain PASS/FAIL lines and a non-zero exit if anything fails:
 *
 * 1. `npm run build` with WH_REVIEW_SNAPSHOT unset. The built server modules must contain
 *    neither the fixture marker nor the development reader's module id: a production front can
 *    never carry a content reader, and packages/sites/scripts/release-front.mjs refuses one too.
 * 2. `astro dev` with WH_REVIEW_SNAPSHOT pointing at a synthetic snapshot written to a temporary
 *    directory outside this repository. The home page must render that snapshot's own words, an
 *    unknown route must answer 404, and Vite's module URL for the reader must answer 404 as well
 *    (it would otherwise hand the whole snapshot to the browser).
 *
 * The dev server runs in its own process group and is stopped here on success and on failure, so
 * this leaves no orphan behind. Nothing here touches a real site: the fixture is synthetic.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

function stopChild() {
	if (stopped || !child?.pid || child.exitCode !== null) return;
	stopped = true;
	try {
		process.kill(-child.pid, "SIGTERM");
	} catch {}
}

process.on("exit", stopChild);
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

async function get(url) {
	const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
	const body = await response.text();
	return { status: response.status, body };
}

/** The synthetic review snapshot: the shapes the frozen contract answers, and nothing real. */
const SUBHEADLINE = "Served from a synthetic review snapshot.";
const snapshot = {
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
					content: [{ _type: "marketing_hero", _version: 1, _key: "k1", headline: "Standalone home", subheadline: SUBHEADLINE }],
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
};

/* ── 1. the production build has no reader ─────────────────────────────────────────────────── */

const buildEnv = { ...process.env };
delete buildEnv.WH_REVIEW_SNAPSHOT;

info("build: npm run build with WH_REVIEW_SNAPSHOT unset");
const build = await run("npm", ["run", "build"], buildEnv);
const built = pass(build.code === 0, `build: npm run build exited ${build.code} in ${seconds(build.ms)}`);
if (!built) info(build.output.split("\n").slice(-25).join("\n"));

const serverDir = join(root, "dist", "server");
const modules = files(serverDir).filter((path) => !path.endsWith(".map") && /\.(mjs|js|cjs)$/.test(path));
const sources = modules.map((path) => ({ path, text: readFileSync(path, "utf8") }));
pass(modules.length > 0, `build: ${modules.length} server modules to scan under dist/server`);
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

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const astro = join(root, "node_modules", ".bin", "astro");
child = spawn(astro, ["dev", "--host", "127.0.0.1", "--port", String(port), "--ignore-lock"], {
	cwd: root,
	env: { ...process.env, WH_REVIEW_SNAPSHOT: fixturePath },
	detached: true,
	stdio: ["ignore", "pipe", "pipe"],
});
let devOutput = "";
child.stdout.on("data", (chunk) => (devOutput += chunk));
child.stderr.on("data", (chunk) => (devOutput += chunk));

let home = null;
let firstRequestMs = 0;
const startedAt = Date.now();
while (Date.now() - startedAt < START_TIMEOUT_MS) {
	try {
		const response = await get(`${origin}/`);
		home = response;
		firstRequestMs = Date.now() - startedAt;
		break;
	} catch {
		await delay(500);
	}
}

try {
	if (!home) {
		pass(false, `dev: no answer from astro dev within ${seconds(START_TIMEOUT_MS)}`);
		info(devOutput.split("\n").slice(-25).join("\n"));
	} else {
		info(`dev: astro dev first request answered after ${seconds(firstRequestMs)} (${firstRequestMs} ms)`);
		pass(home.status === 200, `dev: GET / answered ${home.status} in ${seconds(firstRequestMs)}`);
		pass(home.body.includes(SUBHEADLINE), "dev: GET / carries the snapshot's own words");
		const missing = await get(`${origin}/no-such-route-for-the-standalone-check`);
		pass(missing.status === 404, `dev: GET /no-such-route-for-the-standalone-check answered ${missing.status}`);
		for (const url of [`/@id/__x00__${VIRTUAL}`, `/@id/${VIRTUAL}`]) {
			const leaked = await get(`${origin}${url}`);
			const clean = leaked.status === 404 && !leaked.body.includes(SUBHEADLINE);
			pass(clean, `dev: GET ${url} answered ${leaked.status}${clean ? "" : " and exposed the snapshot"}`);
		}
	}
} finally {
	stopChild();
	const gone = child?.pid ? await groupGone(child.pid) : true;
	pass(gone, `dev: astro dev process group ${child?.pid ?? "?"} stopped, no orphan left`);
}

console.log(`standalone check: ${failed === 0 ? "all PASS" : `${failed} FAIL`}`);
process.exit(failed === 0 ? 0 : 1);
