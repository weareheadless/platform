#!/usr/bin/env node
/**
 * Prove the protected front build workflow is the thing slice 2 says it is, offline.
 *
 *   node packages/sites/scripts/check-workflow.mjs
 *
 * Two halves, both with plain PASS/FAIL lines and a non-zero exit if anything fails:
 *
 * 1. `.github/workflows/build.yml`, read as structure (jobs, steps, `with:`/`env:` values, run
 *    blocks) rather than by searching the file's text: the build job holds no secret and never
 *    persists a credential; the publish job is the one behind the front-publish environment, needs
 *    the build job, and is the only place a secret appears; neither job promotes; the publish job
 *    checks the artifact's provenance, then the approval token, then that the artifact carries
 *    only a front, and only then stores it for that site; it refuses an install the engine the
 *    site already runs cannot serve (a differing but compatible engine is fine), installs the
 *    front on that one site with `install-front.mjs`, and asserts the stored version against the
 *    site's `x-wh-front` afterwards. A workflow is a program, so these are asserted in the order
 *    they run.
 *
 * 2. The artifact path itself, against the real `front/dist`: pack-front.mjs packages it into a
 *    temporary directory with no credentials, and release-front.mjs --from is shown to refuse an
 *    artifact whose manifest names a different sha than the flags — and to stop at the credential
 *    boundary, not at the provenance guard, when the flags agree. No store call is made: the
 *    children run with CLOUDFLARE_* removed from their environment, and the provenance guard in
 *    release-front.mjs runs before `account()`/`bucket()` are reached, so the sentence a refusal
 *    prints says which check spoke.
 *
 * Nothing here reaches the network, and nothing here touches a site.
 */
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflowPath = join(root, ".github/workflows/build.yml");
const packScript = join(root, "packages/sites/scripts/pack-front.mjs");
const releaseScript = join(root, "packages/sites/scripts/release-front.mjs");
const dist = join(root, "front/dist");
const designs = join(root, "front/src/designs");

let failed = 0;
const pass = (ok, message) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${message}`);
	if (!ok) failed += 1;
	return ok;
};
const info = (message) => console.log(`INFO ${message}`);

/* ── a focused reader for the YAML this workflow is written in ─────────────────────────────── */

/**
 * Mapping and sequence nodes by indentation, with block scalars (`run: |`) kept whole. Enough for
 * a GitHub workflow: no anchors, no flow mappings, no multi-document. Blank lines and whole-line
 * comments are dropped, which is why a block scalar loses its blank lines; assertions below only
 * look at statements, never at layout.
 */
function parseStructure(text) {
	const lines = [];
	for (const raw of text.split(/\r?\n/)) {
		const expanded = raw.replace(/\t/g, "  ");
		const trimmed = expanded.trimStart();
		if (!trimmed || trimmed.startsWith("#")) continue;
		lines.push({ indent: expanded.length - trimmed.length, text: trimmed });
	}

	const unquote = (value) => {
		const trimmed = value.trim();
		if (trimmed.length >= 2 && (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1);
		return trimmed;
	};
	const splitKey = (text) => {
		const at = text.search(/:(?:\s|$)/);
		if (at < 0) throw new Error(`not a mapping entry: ${text}`);
		return { key: unquote(text.slice(0, at)), rest: text.slice(at + 1).trim() };
	};

	function valueOf(rest, pos, keyIndent) {
		if (rest === "") {
			if (pos < lines.length && lines[pos].indent > keyIndent) return block(pos, lines[pos].indent);
			return { value: null, pos };
		}
		if (/^[|>][+-]?$/.test(rest)) {
			const body = [];
			while (pos < lines.length && lines[pos].indent > keyIndent) body.push(lines[pos++].text);
			return { value: body.join("\n"), pos };
		}
		return { value: unquote(rest), pos };
	}
	function block(pos, indent) {
		if (lines[pos].text.startsWith("- ")) return sequence(pos, indent);
		return mapping(pos, indent);
	}
	function mapping(pos, indent) {
		const object = {};
		while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith("- ")) {
			const { key, rest } = splitKey(lines[pos].text);
			const value = valueOf(rest, pos + 1, indent);
			object[key] = value.value;
			pos = value.pos;
		}
		return { value: object, pos };
	}
	function sequence(pos, indent) {
		const items = [];
		while (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith("- ")) {
			const rest = lines[pos].text.slice(2);
			const itemIndent = indent + 2;
			if (/^[^:\s][^:]*:(\s|$)/.test(rest)) {
				const { key, rest: value } = splitKey(rest);
				const first = valueOf(value, pos + 1, itemIndent);
				const item = { [key]: first.value };
				let next = first.pos;
				while (next < lines.length && lines[next].indent === itemIndent && !lines[next].text.startsWith("- ")) {
					const entry = splitKey(lines[next].text);
					const read = valueOf(entry.rest, next + 1, itemIndent);
					item[entry.key] = read.value;
					next = read.pos;
				}
				items.push(item);
				pos = next;
			} else {
				items.push(unquote(rest));
				pos += 1;
			}
		}
		return { value: items, pos };
	}

	const parsed = block(0, 0);
	return parsed.value;
}

/** Every string a step contributes: its run block, its `with:` and `env:` values, its name. */
const stepText = (step) => [step.name, step.uses, step.run, JSON.stringify(step.with ?? {}), JSON.stringify(step.env ?? {})].filter(Boolean).join("\n");
const jobText = (job) => (job.steps ?? []).map(stepText).join("\n");
const occurrences = (text, needle) => text.split(needle).length - 1;

/* ── 1. the workflow, as structure ────────────────────────────────────────────────────────── */

const workflow = parseStructure(readFileSync(workflowPath, "utf8"));
const jobs = workflow.jobs ?? {};
const build = jobs.build;
const publish = jobs.publish;
const buildSteps = build?.steps ?? [];
const publishSteps = publish?.steps ?? [];
const stepWithId = (id) => publishSteps.find((step) => step.id === id);
const indexOfStep = (id) => publishSteps.findIndex((step) => step.id === id);

pass(Boolean(build && publish), "build.yml has a build job and a publish job");
pass(build && build["runs-on"] && build.permissions?.contents === "read", "the build job runs with permissions contents: read");
pass(publish && publish["runs-on"] && publish.permissions?.contents === "read", "the publish job runs with permissions contents: read");

const dispatch = workflow.on?.workflow_dispatch?.inputs ?? {};
const wanted = ["site", "repo", "sha", "tree", "approval"];
pass(
	wanted.every((name) => dispatch[name]?.required === "true") && Object.keys(dispatch).length === wanted.length,
	`workflow_dispatch takes exactly site, repo, sha, tree and approval, all required (${Object.keys(dispatch).join(", ")})`,
);

const siteCheckout = buildSteps.find((step) => step.uses?.startsWith("actions/checkout") && step.with?.path === "site-repo");
const secretSteps = buildSteps.filter((step) => occurrences(stepText(step), "secrets.") > 0);
pass(
	secretSteps.length === 1 && secretSteps[0] === siteCheckout && occurrences(stepText(siteCheckout), "secrets.") === 1 && siteCheckout?.with?.token === "${{ secrets.GITHUB_CODE_TOKEN }}",
	"the build job's only secret is GITHUB_CODE_TOKEN, once, as the site checkout's token: (the one private repository it may read)",
);
pass(
	buildSteps.filter((step) => step !== siteCheckout).every((step) => occurrences(stepText(step), "secrets.") === 0),
	"every other build step — including npm ci, npm run build and pack-front.mjs, which run repository code — has no secret",
);
pass(
	Boolean(siteCheckout) && String(siteCheckout.with?.["persist-credentials"]) === "false" && String(siteCheckout.with?.["fetch-depth"]) === "1",
	"the build job checks the site repository into site-repo/ with persist-credentials: false and fetch-depth: 1",
);
pass(siteCheckout?.with?.repository === "${{ inputs.repo }}" && siteCheckout?.with?.ref === "${{ inputs.sha }}", "that checkout uses the dispatched repository and sha, not a branch");
const platformCheckout = buildSteps.find((step) => step.uses?.startsWith("actions/checkout") && !step.with?.repository);
pass(platformCheckout?.with?.ref === "${{ github.sha }}" && String(platformCheckout?.with?.["persist-credentials"]) === "false", "the platform repository is checked out at the commit the workflow ran from, with no persisted credential");
const buildRuns = buildSteps.filter((step) => step.run).map((step) => step.run);
pass(buildRuns.some((run) => /npm ci/.test(run) && /npm run build/.test(run)), "the build job installs and builds the site source it checked out");
pass(
	buildRuns.some((run) => /pack-front\.mjs/.test(run) && /--dist site-repo\/dist/.test(run) && /--designs site-repo\/src\/designs/.test(run) && /--out artifact/.test(run) && /--repo/.test(run) && /--sha/.test(run) && /--tree/.test(run)),
	"the build job packages site-repo/dist with pack-front.mjs, naming the dispatched revision",
);
pass(
	buildSteps.some((step) => step.uses?.startsWith("actions/upload-artifact") && step.with?.path === "artifact/" && step.with?.name === "front-artifact"),
	"the build job uploads artifact/ as the front-artifact",
);

pass(publish?.environment === "front-publish", "the publish job declares environment: front-publish");
pass(
	Array.isArray(publish?.needs) ? publish.needs.includes("build") : publish?.needs === "build",
	"the publish job needs the build job, so it only ever sees a completed artifact",
);
const secretsInPublish = occurrences(jobText(publish), "secrets.");
const otherJobs = Object.entries(jobs).filter(([name]) => name !== "build" && name !== "publish").map(([, job]) => jobText(job)).join("\n");
pass(
	secretsInPublish > 0 && occurrences(jobText(build), "secrets.") === 1 && occurrences(otherJobs, "secrets.") === 0,
	`secrets. appears ${secretsInPublish} times in publish (the site checkout, the store, the Worker read and the install) and once in build (the checkout token); no other job uses one, and none needs a signing key`,
);

const storeIndex = indexOfStep("store");
const storeStep = stepWithId("store");
const sourceIndex = indexOfStep("verify-source");
const approvalIndex = indexOfStep("verify-approval");
const contractIndex = indexOfStep("verify-contract");
const engineIndex = indexOfStep("verify-engine");
const installIndex = indexOfStep("install");
const servingIndex = indexOfStep("verify-serving");
const treeIndex = indexOfStep("verify-tree");
const downloadIndex = publishSteps.findIndex((step) => step.uses?.startsWith("actions/download-artifact"));
const publishById = Object.fromEntries(publishSteps.map((step, index) => [step.id ?? `step-${index}`, step]));

pass(
	[sourceIndex, approvalIndex, contractIndex, storeIndex, engineIndex, installIndex, servingIndex].every((index) => index >= 0),
	"the publish job has the seven steps this contract names: verify-source, verify-approval, verify-contract, store, verify-engine, install, verify-serving",
);
pass(sourceIndex >= 0 && approvalIndex > sourceIndex && contractIndex > approvalIndex && storeIndex > contractIndex, "the publish job verifies in order: source, then approval, then contract, then stores");
pass(storeIndex < engineIndex && engineIndex < installIndex && installIndex < servingIndex, "the publish job stores, then refuses an install the installed engine cannot serve, then installs the front on that site, then checks the site");
pass(
	/store-front\.mjs|release-front\.mjs/.test(storeStep?.run ?? "") && /--from artifact/.test(storeStep?.run ?? "") && /--site/.test(storeStep?.run ?? "") && /\$SITE|inputs\.site/.test(storeStep?.run ?? ""),
	"the store step hands the downloaded artifact to release-front.mjs --from, for one site",
);
pass(/manifest\.source/.test(publishById["verify-source"]?.run ?? "") && /repo/.test(publishById["verify-source"]?.run ?? ""), "verify-source compares the artifact's manifest.source with the dispatched repo/sha/tree");
const approvalRun = publishById["verify-approval"]?.run ?? "";
pass(
	/ES256/.test(approvalRun) &&
		/front-release/.test(approvalRun) &&
		/createPublicKey/.test(approvalRun) &&
		/vars\.FRONT_APPROVAL_JWK/.test(JSON.stringify(publishById["verify-approval"]?.env ?? {})),
	"verify-approval checks an ES256 signature against the public JWK from vars, with no private key in the workflow",
);
pass(
	/aud/.test(approvalRun) && /claims\[field\]|claims\.site|claims\.repo/.test(approvalRun),
	"verify-approval then compares the token's site/repo/sha/tree claims with the dispatch",
);
pass(
	/claims\.exp/.test(approvalRun) &&
		/Number\.isFinite\(claims\.exp\)/.test(approvalRun) &&
		/claims\.exp <= nowSeconds|claims\.exp \* 1000 <= Date\.now\(\)/.test(approvalRun) &&
		!/typeof claims\.exp === "number" &&/.test(approvalRun) &&
		/claims\.iat/.test(approvalRun) &&
		/600/.test(approvalRun),
	"verify-approval requires a finite, unexpired exp within the ten-minute iat/exp window: a token without exp is refused, not skipped",
);
const publishSiteCheckout = publishSteps.find((step) => step.uses?.startsWith("actions/checkout") && step.with?.repository === "${{ inputs.repo }}");
pass(
	Boolean(publishSiteCheckout) &&
		publishSiteCheckout.with?.ref === "${{ inputs.sha }}" &&
		String(publishSiteCheckout.with?.["persist-credentials"]) === "false" &&
		String(publishSiteCheckout.with?.["fetch-depth"]) === "1",
	"the protected publish job checks out the site repository at the approved sha, with no persisted credential",
);
const treeRun = publishById["verify-tree"]?.run ?? "";
const treeEnv = JSON.stringify(publishById["verify-tree"]?.env ?? {});
pass(
	/rev-parse HEAD/.test(treeRun) &&
		/HEAD\^\{tree\}/.test(treeRun) &&
		/status --porcelain/.test(treeRun) &&
		/REFUSED/.test(treeRun) &&
		/SHA/.test(treeEnv) &&
		/TREE/.test(treeEnv),
	"verify-tree derives the checkout commit, tree and cleanliness from git and refuses a dirty checkout or tree mismatch",
);
pass(
	treeIndex >= 0 && downloadIndex >= 0 && treeIndex < downloadIndex && treeIndex < sourceIndex && treeIndex < storeIndex,
	"verify-tree runs in the protected publish job before the artifact is downloaded, compared or stored",
);
pass(
	/not front modules|front\//.test(publishById["verify-contract"]?.run ?? "") &&
		!/current\.json/.test(publishById["verify-contract"]?.run ?? "") &&
		!/releases\//.test(publishById["verify-contract"]?.run ?? ""),
	"verify-contract refuses a file that is not a front module, and names no engine at all: an install is proven against the engine the site runs, not against current.json's",
);
pass(servingIndex > installIndex && /x-wh-front/.test(publishById["verify-serving"]?.run ?? "") && /front-release\.txt/.test(publishById["verify-serving"]?.run ?? ""), "verify-serving polls the site's x-wh-front against the FRONT= version, after the install");
pass(/FRONT=/.test(publishById["store"]?.run ?? "") && /grep -q/.test(publishById["store"]?.run ?? "") && /front-release\.txt/.test(publishById["store"]?.run ?? ""), "the store step keeps the printed FRONT= version for the install and the check that follows");

const engineRun = publishById["verify-engine"]?.run ?? "";
pass(
	/siteEngine/.test(engineRun) && /installed/.test(engineRun) && /fronts\/\$\{front\}\/manifest\.json/.test(engineRun) && /releases\/\$\{installed\}\/manifest\.json/.test(engineRun) && /contracts\.includes\(contract\)/.test(engineRun),
	"verify-engine reads the stored front's manifest contract and the installed engine's manifest, before the install",
);
pass(
	/a differing but compatible engine is allowed/.test(engineRun) && /never moves the engine/.test(engineRun) && /!contracts\.includes\(contract\)/.test(engineRun) && !/installed !== engine/.test(engineRun) && !/engine\.txt/.test(engineRun),
	"verify-engine refuses only an installed engine that does not serve this front's contract: a differing but compatible engine is allowed and is never moved, and no default engine is compared",
);
pass(/--experimental-transform-types/.test(engineRun), "verify-engine runs node with --experimental-transform-types, because packages/sites/src/provision.ts is TypeScript with parameter properties (strip-only refuses them)");
const installRun = publishById["install"]?.run ?? "";
pass(
	/install-front\.mjs/.test(installRun) && /--site "\$SITE"/.test(installRun) && /--front "\$front"/.test(installRun) && /front="\$\(sed -n 's\/\^FRONT=\/\/p' front-release\.txt/.test(installRun),
	"the install step calls install-front.mjs with exactly --site <dispatched site> and --front <stored FRONT= version>",
);
pass(
	!/update-sites\.mjs/.test(installRun) && !/--set-front/.test(installRun) && !/--all\b/.test(installRun) && !/--release\b/.test(installRun) && !/--design\b/.test(installRun) && !/--promote\b/.test(installRun) && !/--front-for-unsplit/.test(installRun) && !/current\.json/.test(installRun),
	"the install step names no fleet script and no fleet flag: not update-sites.mjs, --set-front, --all, --release, --design, --promote or --front-for-unsplit; it names one site and one front",
);
pass(
	!publishSteps.some((step) => /PLATFORM_SIGNING_KEY/.test(stepText(step))) && !Object.hasOwn(publishById["install"]?.env ?? {}, "PLATFORM_SIGNING_KEY"),
	"no step handles PLATFORM_SIGNING_KEY: uploadSiteScript never calls a site's API, so a front-only install mints no site token and has nothing for the CMS signing key to sign",
);

const promotes = publishSteps.filter((step) => /--promote\b/.test(step.run ?? "")).length + buildSteps.filter((step) => /--promote\b/.test(step.run ?? "")).length;
const frontCalls = [...buildSteps, ...publishSteps].filter((step) => /release-front\.mjs/.test(step.run ?? ""));
pass(promotes === 0 && frontCalls.every((step) => /--site/.test(step.run)), "neither job promotes: no --promote anywhere, and every release-front.mjs call is --site (which never writes current.json)");
const installAgent = [...buildSteps, ...publishSteps].filter((step) => /update-sites\.mjs|install-front\.mjs/.test(step.run ?? ""));
pass(
	[...buildSteps, ...publishSteps].every((step) => !/node\s+\S*(create-site|delete-site|update-sites|scripts\/release)\.mjs/.test(step.run ?? "")) &&
		installAgent.length === 1 &&
		installAgent[0] === publishById["install"],
	"neither job creates or deletes a site, releases an engine or runs the fleet update; install-front.mjs appears once, as the install",
);


/* ── 2. the artifact, built for real and refused for real, offline ────────────────────────── */

const cleanEnv = { ...process.env };
delete cleanEnv.CLOUDFLARE_API_TOKEN;
delete cleanEnv.CLOUDFLARE_ACCOUNT_ID;
const run = (script, args, env = cleanEnv) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, cwd: root });

const haveDist = (() => {
	try {
		return statSync(dist).isDirectory();
	} catch {
		return false;
	}
})();
if (!pass(haveDist, `front/dist exists, so the artifact can be packaged from a real build (${dist})`)) {
	console.log(`\n${failed} failed; build front/ first (cd front && npm run build)`);
	process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "wh-workflow-"));
const artifact = join(work, "artifact");
const repo = "weareheadless/platform";
const sha = "0000000000000000000000000000000000000000";
const tree = "0000000000000000000000000000000000000000";

try {
	const packed = run(packScript, ["--dist", dist, "--designs", designs, "--out", artifact, "--repo", repo, "--sha", sha, "--tree", tree]);
	pass(packed.status === 0, `pack-front.mjs packages front/dist with no credentials and no store (exit ${packed.status})`);
	const manifestText = packed.status === 0 ? readFileSync(join(artifact, "manifest.json"), "utf8") : "{}";
	const manifest = JSON.parse(manifestText);
	pass(/^FRONT=[0-9a-f]{12}$/m.test(packed.stdout ?? ""), `pack-front.mjs prints FRONT=<fingerprint> (${(packed.stdout ?? "").match(/^FRONT=.*$/m)?.[0] ?? "none"})`);
	pass(/content-v1/.test(packed.stdout ?? "") && manifest.contract === "content-v1", "the artifact's contract is the one the build declared, not a flag");
	pass(manifest.source?.repo === repo && manifest.source?.sha === sha && manifest.source?.tree === tree, "manifest.json names the revision the flags gave");
	const files = readdirSync(artifact).sort();
	const assetFiles = readdirSync(join(artifact, "assets"));
	const hashes = new Set(Object.values(manifest.assets ?? {}).map((entry) => entry.hash));
	const modules = JSON.parse(gunzipSync(readFileSync(join(artifact, "modules.json.gz"))).toString("utf8"));
	pass(files.includes("manifest.json") && files.includes("modules.json.gz") && files.includes("assets"), `the artifact is manifest.json, modules.json.gz and assets/ (${files.join(", ")})`);
	pass(assetFiles.length > 0 && assetFiles.every((name) => hashes.has(name)), `assets/ holds the ${assetFiles.length} files the manifest names by hash, under the key the store uses`);
	pass(Object.keys(modules).every((name) => name.startsWith("front/")), `modules.json.gz holds ${Object.keys(modules).length} front modules and nothing outside front/`);

	const noProvenance = run(packScript, ["--dist", dist, "--designs", designs, "--out", join(work, "no-source")]);
	pass(noProvenance.status !== 0 && /--no-source/.test(`${noProvenance.stdout}${noProvenance.stderr}`), "pack-front.mjs refuses a build that names no revision, and says --no-source is how to say so deliberately");

	/* The refusal under test: an artifact whose manifest names a different commit than the flags. */
	const tampered = join(work, "tampered");
	cpSync(artifact, tampered, { recursive: true });
	const changed = JSON.parse(readFileSync(join(tampered, "manifest.json"), "utf8"));
	changed.source = { ...changed.source, sha: "1111111111111111111111111111111111111111" };
	writeFileSync(join(tampered, "manifest.json"), JSON.stringify(changed, null, 2));
	const refused = run(releaseScript, ["--from", tampered, "--site", "proof-site", "--repo", repo, "--sha", sha, "--tree", tree]);
	const refusal = `${refused.stdout ?? ""}${refused.stderr ?? ""}`;
	pass(refused.status !== 0, "release-front.mjs --from exits non-zero for an artifact whose manifest.source disagrees with the flags");
	pass(/refusing to store it under a provenance it does not have/.test(refusal) && /sha 1111111111111111111111111111111111111111/.test(refusal), "it refuses in the sentence that names the mismatched field and says so before the store");
	pass(!/CLOUDFLARE_ACCOUNT_ID/.test(refusal) && !/^FRONT=/m.test(refused.stdout ?? ""), "the refusal came from the provenance guard, before account()/bucket(): no credential was read and no store was called");

	/* The control: same artifact, flags that agree. It reaches the credential boundary, which is
	   exactly where this offline check has to stop, and prints no FRONT=. */
	const control = run(releaseScript, ["--from", artifact, "--site", "proof-site", "--repo", repo, "--sha", sha, "--tree", tree]);
	const controlText = `${control.stdout ?? ""}${control.stderr ?? ""}`;
	pass(control.status !== 0 && /CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required/.test(controlText) && !/^FRONT=/m.test(control.stdout ?? ""), "the same artifact with matching flags passes the provenance guard and stops at the credential boundary, so the refusal above is about provenance");
} finally {
	rmSync(work, { recursive: true, force: true });
}

/* ── 3. the guards themselves, run offline against signed tokens and a real git checkout ───── */

/** The JavaScript inside a `node --input-type=module <<'NODE'` run block, as YAML parsed it. */
function nodeHeredoc(run) {
	const lines = String(run ?? "").split("\n");
	const start = lines.findIndex((line) => /^node\b.*<<'NODE'/.test(line));
	const end = start < 0 ? -1 : lines.indexOf("NODE", start + 1);
	if (start < 0 || end < 0) throw new Error("the step has no node heredoc");
	return lines.slice(start + 1, end).join("\n");
}

const verifyWork = mkdtempSync(join(tmpdir(), "wh-verify-"));
try {
	const approvalScript = join(verifyWork, "verify-approval.mjs");
	writeFileSync(approvalScript, nodeHeredoc(publishById["verify-approval"]?.run));
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const jwk = JSON.stringify(publicKey.export({ format: "jwk" }));
	const approvalSha = "a".repeat(40);
	const approvalTree = "b".repeat(40);
	const signToken = (claims) => {
		const header = Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url");
		const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
		const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
		return `${header}.${payload}.${Buffer.from(signature).toString("base64url")}`;
	};
	const baseClaims = () => {
		const now = Math.floor(Date.now() / 1000);
		return { aud: "front-release", site: "proof-site", repo, sha: approvalSha, tree: approvalTree, iat: now, exp: now + 600 };
	};
	const runApproval = (claims) =>
		spawnSync(process.execPath, [approvalScript], {
			encoding: "utf8",
			env: {
				...cleanEnv,
				SITE: "proof-site",
				REPO: repo,
				SHA: approvalSha,
				TREE: approvalTree,
				APPROVAL: signToken(claims),
				FRONT_APPROVAL_JWK: jwk,
			},
		});
	const approvalText = (result) => `${result.stdout ?? ""}${result.stderr ?? ""}`;

	const validClaims = baseClaims();
	const valid = runApproval(validClaims);
	pass(valid.status === 0 && /approval verified/.test(valid.stdout ?? ""), `verify-approval accepts valid signed claims with a ten-minute exp (exit ${valid.status})`);

	const noExp = baseClaims();
	delete noExp.exp;
	const missingExp = runApproval(noExp);
	pass(missingExp.status !== 0 && /no finite expiry \(exp\)/.test(approvalText(missingExp)), "verify-approval refuses a token with no exp instead of skipping expiry");

	const stringExp = { ...baseClaims(), exp: "9999999999" };
	const nonNumericExp = runApproval(stringExp);
	pass(nonNumericExp.status !== 0 && /no finite expiry \(exp\)/.test(approvalText(nonNumericExp)), "verify-approval refuses a non-numeric/non-finite exp");

	const expiredBase = baseClaims();
	const expired = runApproval({ ...expiredBase, iat: expiredBase.iat - 601, exp: expiredBase.iat - 1 });
	pass(expired.status !== 0 && /has expired/.test(approvalText(expired)), "verify-approval refuses an expired token");

	const farFutureBase = baseClaims();
	const farFuture = runApproval({ ...farFutureBase, exp: farFutureBase.iat + 3600 });
	pass(farFuture.status !== 0 && /ten-minute|ten minutes/.test(approvalText(farFuture)), "verify-approval refuses an exp beyond the documented ten-minute window");

	/* The tree guard runs the step's own shell against a real temporary checkout. */
	const treeWork = join(verifyWork, "tree-check");
	const treeRepo = join(treeWork, "site-checkout");
	mkdirSync(treeRepo, { recursive: true });
	const git = (args) => spawnSync("git", args, { cwd: treeRepo, encoding: "utf8" });
	git(["init", "-q"]);
	writeFileSync(join(treeRepo, "README.md"), "fixture\n");
	git(["add", "README.md"]);
	const committed = git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"]);
	if (!pass(committed.status === 0, "tree guard test fixture committed in a temporary git repository")) throw new Error("git fixture could not be committed");
	const head = git(["rev-parse", "HEAD"]).stdout.trim();
	const headTree = git(["rev-parse", "HEAD^{tree}"]).stdout.trim();
	const runTreeStep = (sha, tree) =>
		spawnSync("bash", ["-c", treeRun], {
			cwd: treeWork,
			encoding: "utf8",
			env: { ...cleanEnv, SHA: sha, TREE: tree },
		});

	const treeValid = runTreeStep(head, headTree);
	pass(treeValid.status === 0 && /matching the approved commit and tree/.test(treeValid.stdout ?? ""), `verify-tree accepts a clean checkout at the approved commit and tree (exit ${treeValid.status})`);

	const treeMismatch = runTreeStep(head, "f".repeat(40));
	pass(treeMismatch.status !== 0 && /not the approved/.test(approvalText(treeMismatch)), "verify-tree refuses a checkout whose actual git tree differs from the approved tree");

	const wrongCommit = runTreeStep("0".repeat(40), headTree);
	pass(wrongCommit.status !== 0 && /checked-out commit|not the approved/.test(approvalText(wrongCommit)), "verify-tree refuses a checkout whose HEAD is not the approved commit");

	writeFileSync(join(treeRepo, "untracked.txt"), "dirty\n");
	const dirty = runTreeStep(head, headTree);
	pass(dirty.status !== 0 && /not clean/.test(approvalText(dirty)), "verify-tree refuses a dirty working tree (an untracked file) even when HEAD matches");
	rmSync(join(treeRepo, "untracked.txt"));
} finally {
	rmSync(verifyWork, { recursive: true, force: true });
}

console.log(failed === 0 ? "\nall checks passed" : `\n${failed} ${failed === 1 ? "check" : "checks"} failed`);
process.exit(failed === 0 ? 0 : 1);
