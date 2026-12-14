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
import { describe, it } from "node:test";

import { refusesDevRequest } from "../src/kit/dev-content.ts";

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

	it("has nothing to say about a request with no URL", () => {
		assert.equal(refusesDevRequest(undefined), false);
		assert.equal(refusesDevRequest(null), false);
		assert.equal(refusesDevRequest(""), false);
	});
});
