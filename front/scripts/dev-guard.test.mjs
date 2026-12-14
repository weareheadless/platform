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

	it("refuses a dot that was percent-encoded, once or twice", () => {
		for (const url of ["/%2e%65nv", "/%2Ereview%2Fcontent.json", "/.git/%63onfig", "/%252ereview/content.json"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
	});

	it("refuses a node_modules segment", () => {
		for (const url of ["/node_modules/astro/package.json", "/node_modules", "/x/node_modules/y/index.js"]) {
			assert.equal(refusesDevRequest(url), true, url);
		}
		// A name that merely starts with it is a page, not the directory.
		assert.equal(refusesDevRequest("/node_modulesX/y"), false);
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
