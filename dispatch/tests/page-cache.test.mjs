import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

const HOST = "site-a.weareheadless.site";

function harness({ stored = true } = {}) {
	const matches = [];
	const puts = [];
	const dispatches = [];
	const fetched = [];
	const waiter = [];
	const stale = new Response("stale page", {
		status: 200,
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
	});
	globalThis.caches = {
		default: {
			match: async (key) => {
				matches.push(key);
				return stored ? stale.clone() : undefined;
			},
			put: async (key, response) => {
				puts.push({ key, response });
			},
		},
	};
	const env = {
		SITES_DOMAIN: "weareheadless.site",
		HOSTS: { get: async () => null },
		SITES: {
			get: (name) => {
				dispatches.push(name);
				return {
					fetch: async () => {
						fetched.push(name);
						return new Response("fresh page", {
							status: 200,
							headers: { "content-type": "text/html; charset=utf-8" },
						});
					},
				};
			},
		},
	};
	const ctx = { waitUntil: (promise) => waiter.push(promise) };
	return { matches, puts, dispatches, fetched, env, ctx, settle: () => Promise.all(waiter) };
}

test("a plain GET answers a stored page from the cache without calling the site Worker", async () => {
	const h = harness();
	const answer = await worker.fetch(new Request(`https://${HOST}/`), h.env, h.ctx);
	assert.equal(answer.status, 200);
	assert.equal(await answer.text(), "stale page");
	assert.equal(answer.headers.get("x-wh-cache"), "HIT");
	assert.equal(h.matches.length, 1);
	assert.equal(h.puts.length, 0);
	assert.deepEqual(h.fetched, []);
	await h.settle();
});

test("cache-control: no-cache skips the stored copy, calls the site Worker and refreshes the cache", async () => {
	const h = harness();
	const answer = await worker.fetch(
		new Request(`https://${HOST}/`, { headers: { "cache-control": "no-cache" } }),
		h.env,
		h.ctx,
	);
	assert.equal(answer.status, 200);
	assert.equal(await answer.text(), "fresh page");
	assert.equal(answer.headers.get("x-wh-cache"), "MISS");
	assert.equal(h.matches.length, 0);
	assert.deepEqual(h.dispatches, ["wh-site-site-a"]);
	assert.deepEqual(h.fetched, ["wh-site-site-a"]);
	await h.settle();
	assert.equal(h.puts.length, 1);
	assert.equal(h.puts[0].key.url, `https://${HOST}/`);
	assert.equal(await h.puts[0].response.text(), "fresh page");
});

test("pragma: no-cache skips the stored copy, calls the site Worker and refreshes the cache", async () => {
	const h = harness();
	const answer = await worker.fetch(
		new Request(`https://${HOST}/`, { headers: { pragma: "no-cache" } }),
		h.env,
		h.ctx,
	);
	assert.equal(answer.status, 200);
	assert.equal(await answer.text(), "fresh page");
	assert.equal(answer.headers.get("x-wh-cache"), "MISS");
	assert.equal(h.matches.length, 0);
	assert.deepEqual(h.dispatches, ["wh-site-site-a"]);
	assert.deepEqual(h.fetched, ["wh-site-site-a"]);
	await h.settle();
	assert.equal(h.puts.length, 1);
});
