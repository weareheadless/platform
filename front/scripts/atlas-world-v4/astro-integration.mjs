/**
 * Astro build integration for the native Atlas V4 world package.
 *
 * Normal `astro build` (or `npm run build` in front/) must not depend on a manual
 * preparation step or a committed generated package: `front/public/_front/atlas-world-v4/<hash>/`
 * is generated locally and git-ignored. On build only (never dev/preview/sync), this runs
 * `build.mjs --ensure`: it verifies the existing ignored package against the durable
 * versioned source in `front/vendor/atlas-world-v4/` (and the repo-local Three.js pin), or
 * deterministically generates it when missing/outdated. After Astro emits the build, it
 * proves the generated package was copied intact into `_front/atlas-world-v4/<hash>/`.
 *
 * No network, platform checkout edit, deploy or manual step is involved.
 *
 * Generic build-time option: `ATLAS_WORLD_V4=0` skips package generation/verification and
 * strips any copied world package from the build output (small front without the world).
 * Unset (default) is the full world build, unchanged.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const FRONT = fileURLToPath(new URL("../..", import.meta.url));
const BUILD_SCRIPT = fileURLToPath(new URL("./build.mjs", import.meta.url));
const CLIENT_MANIFEST_TS = join(FRONT, "src/designs/atlas/client/world-v4/manifest.generated.ts");
const PUBLIC_ROOT = join(FRONT, "public/_front/atlas-world-v4");
const WORLD_PACKAGE_ENABLED = process.env.ATLAS_WORLD_V4 !== "0";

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
	if (result.error) throw new Error(`[atlas-world-v4] could not run package ensure: ${result.error.message}`);
	if (result.status !== 0) {
		const detail = `${result.stderr || ""}${result.stdout || ""}`.trim();
		throw new Error(`[atlas-world-v4] package ensure failed${detail ? `: ${detail}` : ` (exit ${result.status})`}`);
	}
	let summary;
	try {
		summary = JSON.parse(result.stdout);
	} catch {
		throw new Error(`[atlas-world-v4] package ensure returned unreadable output: ${String(result.stdout).slice(0, 400)}`);
	}
	if (!summary || !/^[0-9a-f]{12}$/.test(String(summary.hash)) || typeof summary.files !== "number" || typeof summary.sourceRoot !== "string") {
		throw new Error(`[atlas-world-v4] package ensure output is missing hash/file/source totals: ${String(result.stdout).slice(0, 400)}`);
	}
	const action = summary.ensure === "verified" ? "verified" : summary.built ? "generated" : "ensured";
	logger.info(
		`${action} package ${summary.hash} (${summary.files} files, ${summary.rawBytes} bytes) from ${summary.sourceRoot} (pin ${String(summary.sourcePinSha256 || "").slice(0, 12)}); base /_front/atlas-world-v4/${summary.hash}/`,
	);
	return summary;
}

function currentHashFromSource() {
	if (!existsSync(CLIENT_MANIFEST_TS)) throw new Error("[atlas-world-v4] manifest.generated.ts is missing after package ensure");
	const match = /"hash":\s*"([0-9a-f]{12})"/.exec(readFileSync(CLIENT_MANIFEST_TS, "utf8"));
	if (!match) throw new Error("[atlas-world-v4] manifest.generated.ts does not name a package hash");
	return match[1];
}

function verifyBuildOutput(dir, hash, logger) {
	const candidates = [
		new URL(`_front/atlas-world-v4/${hash}/`, dir),
		new URL(`client/_front/atlas-world-v4/${hash}/`, dir),
	];
	const outputUrl = candidates.find((url) => existsSync(new URL("manifest.json", url).pathname));
	if (!outputUrl) {
		throw new Error(
			`[atlas-world-v4] generated package ${hash} is not present in the Astro build output (checked ${candidates.map((url) => fileURLToPath(url)).join(", ")}); front/public/_front/atlas-world-v4 was not copied into the front artifact`,
		);
	}
	const outputDir = fileURLToPath(outputUrl);
	const outputRoot = join(outputDir, "..");
	const rootEntries = readdirSync(outputRoot).sort();
	if (rootEntries.length !== 1 || rootEntries[0] !== hash) {
		throw new Error(`[atlas-world-v4] build output _front/atlas-world-v4 contains unexpected entries (${rootEntries.join(", ")}); expected only ${hash}`);
	}
	const sourceDir = join(PUBLIC_ROOT, hash);
	const sourceManifestText = readFileSync(join(sourceDir, "manifest.json"), "utf8");
	const outputManifestText = readFileSync(join(outputDir, "manifest.json"), "utf8");
	if (sourceManifestText !== outputManifestText) throw new Error(`[atlas-world-v4] build output manifest for ${hash} differs from the generated package`);
	const manifest = JSON.parse(sourceManifestText);
	let checked = 0;
	let bytes = 0;
	for (const [rel, entry] of Object.entries(manifest.files)) {
		const outFile = join(outputDir, rel);
		if (!existsSync(outFile)) throw new Error(`[atlas-world-v4] build output is missing package file ${rel} (package ${hash})`);
		const buf = readFileSync(outFile);
		if (buf.length !== entry.bytes || sha256(buf) !== entry.sha256) {
			throw new Error(`[atlas-world-v4] build output package file ${rel} does not match package ${hash}`);
		}
		checked++;
		bytes += buf.length;
	}
	const actual = walkFiles(outputDir).filter((rel) => rel !== "manifest.json");
	if (actual.length !== checked) throw new Error(`[atlas-world-v4] build output package file count ${actual.length} != ${checked}`);
	if (bytes !== manifest.totals.rawBytes) throw new Error(`[atlas-world-v4] build output package bytes ${bytes} != ${manifest.totals.rawBytes}`);
	logger.info(`verified build output copy /_front/atlas-world-v4/${hash}/ (${checked} files, ${bytes} bytes)`);
}

export function atlasWorldV4Package() {
	let expectedHash = null;
	return {
		name: "atlas-world-v4-package",
		hooks: {
			"astro:config:setup": ({ command, logger }) => {
				if (command !== "build") return;
				if (!WORLD_PACKAGE_ENABLED) {
					logger.info("ATLAS_WORLD_V4=0: skipping world package generation; build output will omit /_front/atlas-world-v4/");
					return;
				}
				const summary = runEnsure(logger);
				expectedHash = summary.hash;
			},
			"astro:build:done": ({ dir, logger }) => {
				if (!WORLD_PACKAGE_ENABLED) {
					for (const rel of ["_front/atlas-world-v4/", "client/_front/atlas-world-v4/"]) {
						rmSync(fileURLToPath(new URL(rel, dir)), { recursive: true, force: true });
					}
					logger.info("ATLAS_WORLD_V4=0: world package omitted from build output");
					return;
				}
				const hash = expectedHash || currentHashFromSource();
				verifyBuildOutput(dir, hash, logger);
			},
		},
	};
}
