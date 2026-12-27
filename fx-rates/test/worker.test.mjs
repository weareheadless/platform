// Run the actual entry under workerd. Local Secrets Store + KV; no public egress.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const ROOT = "https://fx.example";
const QUOTE = "/v1/convert?from=USD&to=MXN&amount=45";
const RATES = { MXN: 17.5, CAD: 1.4, EUR: 0.9 };
const POST = { method: "POST", headers: { authorization: "Bearer fixture-refresh" } };

async function start(t) {
	const provider = {
		calls: [],
		status: 200,
		body: {
			result: "success",
			time_last_update_utc: new Date(Date.now() - 60_000).toISOString(),
			base_code: "USD",
			conversion_rates: { ...RATES, GBP: 0.8 },
		},
	};
	const mf = new Miniflare(convertV4MiniflareOptions({
		// Latest date supported by the repository's locked workerd.
		compatibilityDate: "2026-09-08",
		modules: ["index", "rates", "reads"].map((name) => ({
			type: "ESModule",
			path: fileURLToPath(new URL(`../src/${name}.mjs`, import.meta.url)),
		})),
		kvNamespaces: ["FX"],
		secretsStoreSecrets: {
			EXCHANGE_RATE_API_KEY: { store_id: "local", secret_name: "provider" },
			REFRESH_TOKEN: { store_id: "local", secret_name: "refresh" },
		},
		outboundService: async (request) => {
			provider.calls.push([request.method, request.url]);
			const headers = provider.status === 302 ? { location: "https://elsewhere.example/" } : {};
			return Response.json(provider.body, { status: provider.status, headers });
		},
	}));
	t.after(() => mf.dispose());
	const secret = async (binding, value) => (await mf.getSecretsStoreSecretAPI(binding))().create(value);
	const request = (path, init) => mf.dispatchFetch(ROOT + path, init);
	return { mf, provider, secret, request, kv: await mf.getKVNamespace("FX") };
}

function checkPrivate(response, status) {
	assert.equal(response.status, status);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(response.headers.get("access-control-allow-origin"), null);
}

test("refresh fails closed without the secret, on a bad bearer or on any other method", async (t) => {
	const { provider, secret, request, kv } = await start(t);
	checkPrivate(await request("/refresh", POST), 403);
	await secret("REFRESH_TOKEN", "fixture-refresh");
	for (const init of [
		{ method: "POST" },
		{ method: "POST", headers: { authorization: "Bearer fixture-refresH" } },
		{ method: "POST", headers: { authorization: "Bearer short" } },
		...["GET", "HEAD", "OPTIONS", "PUT"].map((method) => ({ ...POST, method })),
	]) {
		const res = await request("/refresh/?token=fixture-refresh", init);
		checkPrivate(res, 403);
		assert.equal(await res.text(), init.method === "HEAD" ? "" : '{"error":"forbidden"}');
	}
	const missingKey = await request("/refresh", POST);
	checkPrivate(missingKey, 503);
	assert.deepEqual(await missingKey.json(), { error: "rates_unavailable" });
	assert.deepEqual(provider.calls, []);
	assert.equal(await kv.get("latest"), null);
});

test("authorized refresh writes both keys, sanitized provider failure preserves both", async (t) => {
	const { provider, secret, request, kv } = await start(t);
	await secret("REFRESH_TOKEN", "fixture-refresh");
	await secret("EXCHANGE_RATE_API_KEY", "fixture/provider");
	const fresh = await request("/refresh", POST);
	checkPrivate(fresh, 200);
	const record = await fresh.json();
	const day = record.last_updated.slice(0, 10);
	assert.deepEqual(record.rates, RATES);
	assert.deepEqual(provider.calls, [["GET", "https://v6.exchangerate-api.com/v6/fixture%2Fprovider/latest/USD"]]);
	for (const status of [302, 502]) {
		provider.status = status;
		provider.body = { message: "private provider error" };
		const failed = await request("/refresh", POST);
		checkPrivate(failed, 503);
		assert.deepEqual(await failed.json(), { error: "rates_unavailable" });
	}
	for (const key of [day, "latest"]) {
		assert.deepEqual(JSON.parse(await kv.get(key)), record);
		assert.deepEqual(await (await request(`/${key}`)).json(), record);
	}
	assert.equal(provider.calls.length, 3);
	assert.ok(provider.calls.every(([, url]) => url === provider.calls[0][1]));
});

test("cron refreshes without an operator credential; public reads recover from a damaged latest", async (t) => {
	const { mf, provider, secret, request, kv } = await start(t);
	await secret("EXCHANGE_RATE_API_KEY", "fixture-provider");
	const worker = await mf.getWorker();
	assert.equal((await worker.scheduled({ cron: "0 7 * * *" })).outcome, "ok");
	const record = JSON.parse(await kv.get("latest"));
	assert.deepEqual(record.rates, RATES);
	assert.equal(await kv.get(record.last_updated.slice(0, 10)), JSON.stringify(record));
	await kv.put("latest", "{");
	const res = await request(QUOTE, { headers: { Origin: "https://example.org" } });
	assert.equal(res.status, 200);
	assert.equal(res.headers.get("access-control-allow-origin"), "*");
	assert.match(res.headers.get("cache-control"), /^public, max-age=\d+$/);
	const quote = await res.json();
	assert.equal(quote.fallback, true);
	assert.equal(quote.converted, 787.5);
	assert.equal(quote.asOf, provider.body.time_last_update_utc.slice(0, 10));
	assert.equal(await (await request(QUOTE, { method: "HEAD" })).text(), "");
	await kv.delete(record.last_updated.slice(0, 10));
	const unavailable = await request(QUOTE);
	assert.equal(unavailable.status, 503);
	assert.equal(unavailable.headers.get("cache-control"), "no-store");
	assert.deepEqual(await unavailable.json(), { error: "rates_unavailable" });
	assert.equal(provider.calls.length, 1);
	provider.status = 503;
	assert.equal((await worker.scheduled({ cron: "0 7 * * *" })).outcome, "exception");
	assert.equal(await kv.get("latest"), "{");
	assert.equal(await kv.get(record.last_updated.slice(0, 10)), null);
});
