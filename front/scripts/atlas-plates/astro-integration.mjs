/**
 * Astro build integration for the Atlas plate image package.
 *
 * Normal `astro build` (or `npm run build` in front/) must not depend on a manual
 * preparation step or a committed generated package: `front/public/_front/atlas-plates/<set>/`
 * is generated locally and git-ignored. On build only (never dev/preview/sync), this runs
 * `build.mjs --ensure`: it verifies the existing ignored package against the durable
 * versioned source in `front/vendor/atlas-plates/`, or deterministically generates it when
 * missing/outdated. After Astro emits the build, it proves the package was copied intact
 * into `_front/atlas-plates/<set>/`.
 *
 * No network, platform checkout edit, deploy or manual step is involved.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const FRONT = fileURLToPath(new URL("../..", import.meta.url));
const BUILD_SCRIPT = fileURLToPath(new URL("./build.mjs", import.meta.url));
const PUBLIC_ROOT = join(FRONT, "public/_front/atlas-plates");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function walkFiles(dir, base = dir) {
	const out = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, base));
		else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
	}
	return out;
}

function runEnsure(logger) {
	const result = spawnSync(process.execPath, [BUILD_SCRIPT, "--ensure"], {
		cwd: FRONT,
		encoding: "utf8",
		env: process.env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (result.error) throw new Error(`[atlas-plates] could not run package ensure: ${result.error.message}`);
	if (result.status !== 0) {
		const detail = `${result.stderr || ""}${result.stdout || ""}`.trim();
		throw new Error(`[atlas-plates] package ensure failed${detail ? `: ${detail}` : ` (exit ${result.status})`}`);
	}
	let summary;
	try {
		summary = JSON.parse(result.stdout);
	} catch {
		throw new Error(`[atlas-plates] package ensure returned unreadable output: ${String(result.stdout).slice(0, 400)}`);
	}
	if (!summary || !/^[0-9a-f]{8,64}$/.test(String(summary.set)) || typeof summary.files !== "number" || typeof summary.rawBytes !== "number") {
		throw new Error(`[atlas-plates] package ensure output is missing set/file/byte totals: ${String(result.stdout).slice(0, 400)}`);
	}
	const action = summary.ensure === "verified" ? "verified" : summary.built ? "generated" : "ensured";
	logger.info(`${action} plate package ${summary.set} (${summary.files} files, ${summary.rawBytes} bytes) at ${summary.base}`);
	return summary;
}

function verifyBuildOutput(dir, set, logger) {
	const candidates = [new URL(`_front/atlas-plates/${set}/`, dir), new URL(`client/_front/atlas-plates/${set}/`, dir)];
	const outputUrl = candidates.find((url) => existsSync(new URL("manifest.json", url).pathname));
	if (!outputUrl) {
		throw new Error(
			`[atlas-plates] plate package ${set} is not present in the Astro build output (checked ${candidates.map((url) => fileURLToPath(url)).join(", ")}); front/public/_front/atlas-plates was not copied into the front artifact`,
		);
	}
	const outputDir = fileURLToPath(outputUrl);
	const outputRoot = join(outputDir, "..");
	const rootEntries = readdirSync(outputRoot).sort();
	if (rootEntries.length !== 1 || rootEntries[0] !== set) {
		throw new Error(`[atlas-plates] build output _front/atlas-plates contains unexpected entries (${rootEntries.join(", ")}); expected only ${set}`);
	}
	const sourceDir = join(PUBLIC_ROOT, set);
	if (readFileSync(join(sourceDir, "manifest.json"), "utf8") !== readFileSync(join(outputDir, "manifest.json"), "utf8")) {
		throw new Error(`[atlas-plates] build output manifest for ${set} differs from the generated package`);
	}
	const manifest = JSON.parse(readFileSync(join(sourceDir, "manifest.json"), "utf8"));
	let checked = 0;
	let bytes = 0;
	for (const [rel, entry] of Object.entries(manifest.files)) {
		const outFile = join(outputDir, rel);
		if (!existsSync(outFile)) throw new Error(`[atlas-plates] build output is missing plate ${rel} (set ${set})`);
		const buf = readFileSync(outFile);
		if (buf.length !== entry.bytes || sha256(buf) !== entry.sha256) throw new Error(`[atlas-plates] build output plate ${rel} does not match set ${set}`);
		checked++;
		bytes += buf.length;
	}
	const actual = walkFiles(outputDir).filter((rel) => rel !== "manifest.json");
	if (actual.length !== checked) throw new Error(`[atlas-plates] build output plate count ${actual.length} != ${checked}`);
	if (bytes !== manifest.totals.rawBytes) throw new Error(`[atlas-plates] build output bytes ${bytes} != ${manifest.totals.rawBytes}`);
	logger.info(`verified build output copy /_front/atlas-plates/${set}/ (${checked} files, ${bytes} bytes)`);
}

export function atlasPlatesPackage() {
	let expectedSet = null;
	return {
		name: "atlas-plates-package",
		hooks: {
			"astro:config:setup": ({ command, logger }) => {
				if (command !== "build") return;
				// A render tree left under public/ would be copied into the artifact at the dead
				// `/atlas-plates/` URL — a second, unverified copy of the set. It is a source,
				// not a shipped path: move it out (or delete it; the vendored set is durable).
				if (existsSync(join(FRONT, "public/atlas-plates"))) {
					throw new Error(
						"[atlas-plates] front/public/atlas-plates is a render tree and must not be inside public/; it would ship as /atlas-plates/. Move it out of public/ (e.g. `mv front/public/atlas-plates front/.plates-render/atlas-plates` and pass --root to scripts/build-plate-index.mjs) or delete it.",
					);
				}
				const summary = runEnsure(logger);
				expectedSet = summary.set;
			},
			"astro:build:done": ({ dir, logger }) => {
				if (!expectedSet) throw new Error("[atlas-plates] plate package was not ensured before the build finished");
				verifyBuildOutput(dir, expectedSet, logger);
			},
		},
	};
}
