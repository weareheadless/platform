#!/usr/bin/env node
/**
 * The developer reference's drift check, as a test.
 *
 *   npm run docs:check   (the same script, run directly)
 *   npm run test:guard    (this file through `node --test`)
 *
 * Fails when a route or a D1 table exists in code and is not listed in `docs/dev/`, or is listed
 * and no longer exists. The pages it checks are the marker blocks named in `DOCS_BLOCKS`
 * (`scripts/docs/lib.mjs`).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "..", "..");

function runCheck() {
	return spawnSync(process.execPath, [join(import.meta.dirname, "check-drift.mjs")], {
		cwd: root,
		encoding: "utf8",
	});
}

describe("docs/dev reference", () => {
	it("matches the routes and tables in code", () => {
		const result = runCheck();
		assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
		assert.match(result.stdout, /^docs\/dev in sync: \d+ routes, \d+ tables\.$/m);
	});

	it("has a page for every generated block", () => {
		// A block in DOCS_BLOCKS whose page lost its markers is silent drift: nothing rewrites it
		// and nothing fails. The checker reports a missing block as a problem, so the assertion
		// above already covers it; this keeps the intent visible in the test name.
		const result = runCheck();
		assert.doesNotMatch(result.stderr, /no <!-- docs:/);
	});
});
