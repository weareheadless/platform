#!/usr/bin/env node
/**
 * The development server's path guard, unit tested.
 *
 *   npm run test:guard     (or: node --test scripts/dev-guard.test.mjs)
 *
 * `src/kit/dev-content.ts` (which exports it) is the rule the dev server applies before Vite can
 * serve anything; this holds that rule, not a copy of it. The real server is held to the same answer
 * in `scripts/check-standalone.mjs`, which starts `astro dev` and asks it over HTTP.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import devContent, { devPreviewRoots, platformSource, refusesDevRequest } from "../src/kit/dev-content.ts";

describe("the development server's path guard", () => {
	it("refuses the review's own directory, at any depth", () => {
		// `.review/content.json` is the review itself: the owner's unpublished words on disk.
		for (const url of ["/.review/content.json", "/.review/", "/blog/.review/content.json", "/.review/content.json?c=1"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("refuses a dot-led segment wherever it is, not only at the root", () => {
		for (const url of ["/.env", "/.git/config", "/.astro/types.d.ts", "/services/.env.local", "/deep/path/.ssh/id_rsa"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("allows a site's own `.well-known` files, which are routes rather than dotfiles", () => {
		// `public/.well-known/security.txt` and the app-association files are served from the site's
		// root in every other environment, so a review must serve them too. Only the leading
		// directory name, and only that name: the review, the clone and env files stay refused.
		for (const url of ["/.well-known/security.txt", "/.well-known/apple-app-site-association", "/.well-known/"]) {
			assert.equal(refusesDevRequest(url), false, url);
		}
		for (const url of ["/blog/.well-known/x", "/.well-known/.env", "/.well-knownX/security.txt", "/%2Ewell-known%2F.review%2Fcontent.json"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("refuses a dot that was percent-encoded, once or twice", () => {
		for (const url of ["/%2e%65nv", "/%2Ereview%2Fcontent.json", "/.git/%63onfig", "/%252ereview/content.json"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("refuses a node_modules segment, except Vite's pre-bundled dependencies", () => {
		for (const url of [
			"/node_modules/astro/package.json",
			"/node_modules",
			"/src/node_modules/x",
			"/x/node_modules/y/index.js",
			// The allowance is exactly `.vite/deps/<file>`: a `.vite` path outside `deps`, the
			// `deps` directory itself, and a name that only starts with `deps` are all refused.
			"/node_modules/.vite/config.js",
			"/node_modules/.vite/deps",
			"/node_modules/.vite/deps/",
			"/node_modules/.vite/depsX/gsap.js",
			"/.vite/deps/gsap.js",
			"/node_modules/.vite/deps/../astro/package.json",
			// Only the literal path is the allowance: a form that still has its dot encoded does not
			// name it, and no real request needs the encoding.
			"/node_modules/%2evite/deps/gsap.js",
		]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
		// A name that merely starts with it is a page, not the directory.
		assert.equal(refusesDevRequest("/node_modulesX/y"), false);
	});

	it("allows Vite's pre-bundled dependency files, which the browser is meant to fetch", () => {
		/* `src/designs/_shared/motion-kit.ts` imports `gsap` and `lenis`, and Vite rewrites those to
		   these URLs; refusing them lost a review's animation. They are generated code, not the
		   snapshot's own files. */
		for (const url of [
			"/node_modules/.vite/deps/gsap.js",
			"/node_modules/.vite/deps/lenis.js",
			"/node_modules/.vite/deps/chunk-ABC123.js?v=9f2c1a",
			"/node_modules/.vite/deps/_metadata.json",
		]) {
			assert.equal(refusesDevRequest(url), false, url);
		}
	});

	it("refuses a Windows-style path", () => {
		for (const url of ["/C:/srv/site/.env", "/C:\\srv\\site\\app.js", "\\..\\.review\\content.json", "/a\\b"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("refuses a path it cannot decode, rather than assuming it is safe", () => {
		assert.equal(refusesDevRequest("/%zz"), true);
	});

	it("allows the routes and assets a page is made of", () => {
		for (const url of [
			"/",
			"/about",
			"/blog/first-post",
			"/about%2Fteam",
			"/_astro/index.abc123.css",
			"/@vite/client",
			"/src/kit/engine.ts",
			"/search?q=.env",
			"/search?next=/.git/config",
		]) {
			assert.equal(refusesDevRequest(url), false, url);
		}
	});

	it("allows /@fs module paths only inside the preview snapshot and its dependency roots", () => {
		const roots = [
			{ path: "/home/admin/.cache/proof/tenant/agent-revisions/rev-1", kind: "snapshot" },
			{ path: "/home/admin/.cache/proof/tenant/agent-node-modules", kind: "deps_root" },
			{ path: "/home/admin/.cache/proof/tenant/agent-node-modules/node_modules", kind: "deps_node_modules" },
		];
		for (const url of [
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/src/kit/engine.ts",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/node_modules/vite/dist/client/env.mjs",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/node_modules/.vite/deps/gsap.js",
			"/@fs/home/admin/.cache/proof/tenant/agent-node-modules/node_modules/vite/dist/client/env.mjs",
			"/@fs/home/admin/.cache/proof/tenant/agent-node-modules/node_modules/.vite/deps/gsap.js",
			"/@fs/home/admin/.cache/proof/tenant/agent-node-modules/.vite/deps/gsap.js",
		]) {
			assert.equal(refusesDevRequest(url, roots), false, url);
		}
		for (const url of [
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/.review/content.json",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/revision.json",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/src/node_modules/x",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/.astro/types.d.ts",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/node_modules/.cache/x",
			"/@fs/home/admin/.cache/proof/tenant/agent-node-modules/dependencies.json",
			"/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/node_modules/.vite/deps/../../.review/content.json",
			"/@fs/home/admin/other/package.json",
			"/@fs/home/admin/.cache/foo",
		]) {
			assert.equal(refusesDevRequest(url, roots), true, url);
		}
		// Without roots, /@fs is refused rather than falling through to the generic rule.
		assert.equal(refusesDevRequest("/@fs/home/admin/.cache/proof/tenant/agent-revisions/rev-1/src/kit/engine.ts"), true);
	});

	it("allows /@fs modules only inside the revision and its dependency tree", () => {
		const base = mkdtempSync(join(tmpdir(), "wh-dev-guard-"));
		try {
			const site = join(base, "agent-revisions", "rev-1");
			const deps = join(base, "agent-node-modules", "node_modules");
			mkdirSync(join(site, "src"), { recursive: true });
			mkdirSync(join(site, ".review"), { recursive: true });
			mkdirSync(join(deps, "vite", "dist"), { recursive: true });
			writeFileSync(join(site, "src", "page.js"), "export const ok = 1;\n");
			writeFileSync(join(site, ".review", "content.json"), "{}\n");
			writeFileSync(join(site, "revision.json"), "{}\n");
			writeFileSync(join(site, ".env"), "SECRET=1\n");
			writeFileSync(join(deps, "vite", "dist", "env.mjs"), "export default {};\n");
			symlinkSync(deps, join(site, "node_modules"), "dir");
			const roots = devPreviewRoots(site);
			for (const url of [
				`/@fs${join(site, "src", "page.js")}`,
				`/@fs${join(site, "node_modules", "vite", "dist", "env.mjs")}`,
				`/@fs${join(deps, "vite", "dist", "env.mjs")}`,
				`/@fs${join(site, "node_modules", ".vite", "deps", "gsap.js")}`,
			]) {
				assert.equal(refusesDevRequest(url, roots), false, url);
			}
			for (const url of [
				`/@fs${join(site, ".review", "content.json")}`,
				`/@fs${join(site, "revision.json")}`,
				`/@fs${join(site, ".env")}`,
				`/@fs${join(site, "src", "..", "revision.json")}`,
				`/@fs${join(site, "node_modules", "vite", "package.json", "..", "..", "..", "revision.json")}`,
				`/@fs${join(base, "agent-node-modules", "dependencies.json")}`,
				"/@fs/etc/passwd",
				"/@fs/tmp",
			]) {
				assert.equal(refusesDevRequest(url, roots), true, url);
			}
			assert.equal(refusesDevRequest(`/@fs${join(site, "src", "page.js")}`), true, "no roots means no /@fs access");
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});

	it("has nothing to say about a request with no URL", () => {
		assert.equal(refusesDevRequest(undefined), false);
		assert.equal(refusesDevRequest(null), false);
		assert.equal(refusesDevRequest(""), false);
	});
});


describe("the platform development content reader", () => {
	it("asks the content route for each call with the non-secret site id and repository", async () => {
		const source = platformSource({
			url: "http://platform.internal/api/internal/site-content",
			siteId: "site-1",
			repository: "weareheadless/site-1-site",
			contract: "content-v2",
		});
		assert.match(source, /WH_DEV_PLATFORM_MARKER/);
		assert.doesNotMatch(source, /token|secret|authorization/i);
		const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
		const calls = [];
		const original = globalThis.fetch;
		globalThis.fetch = async (url, init) => {
			calls.push({ url, method: init.method, body: JSON.parse(init.body), headers: init.headers });
			return new Response(JSON.stringify({ settings: {}, menus: {} }), { status: 200 });
		};
		try {
			const answered = await module.default({ json: async () => ({ fn: "site", args: { menus: ["primary"] } }) });
			assert.equal(answered.status, 200);
		} finally {
			globalThis.fetch = original;
		}
		assert.deepEqual(calls, [
			{
				url: "http://platform.internal/api/internal/site-content",
				method: "POST",
				body: { siteId: "site-1", repository: "weareheadless/site-1-site", contract: "content-v2", fn: "site", args: { menus: ["primary"] } },
				headers: { "content-type": "application/json", accept: "application/json" },
			},
		]);
	});

	it("wins over a review snapshot and needs a site id and repository", () => {
		const values = {
			WH_PLATFORM_CONTENT_URL: "http://platform.internal/api/internal/site-content",
			WH_PLATFORM_SITE_ID: "site-1",
			WH_PLATFORM_SITE_REPO: "weareheadless/site-1-site",
			WH_REVIEW_SNAPSHOT: "/nonexistent/snapshot.json",
		};
		const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
		Object.assign(process.env, values);
		const load = () => {
			let config;
			const integration = devContent("content-v1");
			integration.hooks["astro:config:setup"]({
				command: "dev",
				updateConfig(next) {
					config = next;
				},
				logger: { info() {} },
			});
			return config.vite.plugins.find((entry) => entry.name === "wh-dev-content:virtual").load("\0virtual:wh-review-content");
		};
		try {
			const loaded = load();
			assert.match(loaded, /WH_DEV_PLATFORM_MARKER/);
			assert.match(loaded, /site-1/);
			assert.doesNotMatch(loaded, /snapshot\.json/);

			delete process.env.WH_PLATFORM_SITE_ID;
			assert.match(load(), /WH_PLATFORM_SITE_ID/);

			delete process.env.WH_PLATFORM_CONTENT_URL;
			assert.doesNotMatch(load(), /WH_DEV_PLATFORM_MARKER/);
			assert.match(load(), /snapshot\.json/);
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});
});
