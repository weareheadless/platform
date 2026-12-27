// Acceptance tests for fx-rates/src/reads.mjs, run with:
//   node --test fx-rates/test/reads.test.mjs
//
// Fixtures use a fixed `now` (2026-12-27T12:00:00Z) so freshness, cache TTL and
// the UTC-day boundary are exact. Records are stored exactly as the Worker's
// refresh writes them, and every wait is exercised through the fake KV.

import { test } from "node:test";
import assert from "node:assert/strict";

import { readRates } from "../src/reads.mjs";

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0); // Sunday 2026-12-27 12:00 UTC
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const WINDOW = 72 * HOUR;

const BASE_RATES = { MXN: 17.5, CAD: 1.37, EUR: 0.92 };
const TODAY = "2026-12-27";

function dayKey(offset = 0) {
	return new Date(NOW - offset * 24 * HOUR).toISOString().slice(0, 10);
}

function makeRecord({
	lastUpdated = "2026-12-27T11:00:00.000Z",
	sourceUpdated = "Sun, 27 Dec 2026 10:00:00 +0000",
	rates = BASE_RATES,
	baseCode = "USD",
	source = "exchangerate-api",
} = {}) {
	return {
		last_updated: lastUpdated,
		base_code: baseCode,
		rates,
		source,
		source_updated: sourceUpdated,
	};
}

function makeEnv(entries = {}, { failKeys = [] } = {}) {
	const store = new Map(
		Object.entries(entries).map(([key, value]) => [
			key,
			typeof value === "string" ? value : JSON.stringify(value),
		]),
	);
	const reads = [];
	const env = {
		FX: {
			get: async (key) => {
				reads.push(key);
				if (failKeys.includes(key)) throw new Error("kv unavailable");
				return store.has(key) ? store.get(key) : null;
			},
		},
	};
	return { env, reads };
}

function request(method, path) {
	return new Request(`https://fx.test${path}`, { method });
}

async function call(env, method, path, now = NOW) {
	return readRates(request(method, path), env, now);
}

async function jsonBody(response) {
	const text = await response.text();
	return text === "" ? null : JSON.parse(text);
}

function cacheMaxAge(response) {
	const header = response.headers.get("cache-control") || "";
	const match = /public, max-age=(\d+)/.exec(header);
	assert.ok(match, `expected public max-age, got ${header}`);
	return Number(match[1]);
}

function assertCors(response) {
	assert.equal(response.headers.get("access-control-allow-origin"), "*");
	assert.equal(response.headers.get("access-control-allow-credentials"), null);
}

async function assertError(response, status, code) {
	assert.equal(response.status, status);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(response.headers.get("content-type"), "application/json");
	assertCors(response);
	const body = await jsonBody(response);
	if (body !== null) assert.deepEqual(body, { error: code });
	return body;
}

const EXPECTED_LATEST_KEYS = [
	"last_updated",
	"base_code",
	"rates",
	"source",
	"source_updated",
];
const EXPECTED_CONVERT_KEYS = [
	"from",
	"to",
	"amount",
	"rate",
	"converted",
	"asOf",
	"fetchedAt",
	"source",
	"sourceUpdated",
	"fallback",
];

test("GET /latest serves only the legacy fields and compares today's dated copy", async () => {
	const { env, reads } = makeEnv({ latest: makeRecord() });
	const response = await call(env, "GET", "/latest");

	assert.equal(response.status, 200);
	assertCors(response);
	assert.equal(response.headers.get("cache-control"), "public, max-age=900");
	const body = await jsonBody(response);
	assert.deepEqual(body, makeRecord());
	assert.deepEqual(Object.keys(body).sort(), [...EXPECTED_LATEST_KEYS].sort());
	assert.deepEqual(Object.keys(body.rates), ["MXN", "CAD", "EUR"]);
	assert.deepEqual(reads, ["latest", TODAY]);
});

test("GET / and trailing slashes resolve to latest", async () => {
	for (const path of ["/", "/latest/", "//", "/latest///"]) {
		const { env, reads } = makeEnv({ latest: makeRecord() });
		const response = await call(env, "GET", path);
		assert.equal(response.status, 200, path);
		assert.deepEqual(await jsonBody(response), makeRecord(), path);
		assert.deepEqual(reads, ["latest", TODAY], path);
	}
});

test("latest does not leak extra KV fields", async () => {
	const record = {
		...makeRecord(),
		secret_internal: "KV-INTERNAL-CANARY",
		rates: { ...BASE_RATES, GBP: 0.79 },
	};
	const { env } = makeEnv({ latest: record });
	const response = await call(env, "GET", "/latest");
	const text = await response.text();
	assert.equal(text.includes("KV-INTERNAL"), false);
	assert.equal(text.includes("GBP"), false);
});

test("HEAD is bodyless but keeps status and headers", async () => {
	const { env, reads } = makeEnv({ latest: makeRecord() });
	const response = await call(env, "HEAD", "/latest");
	assert.equal(response.status, 200);
	assert.equal(await response.text(), "");
	assert.equal(response.headers.get("content-type"), "application/json");
	assert.equal(response.headers.get("cache-control"), "public, max-age=900");
	assert.deepEqual(reads, ["latest", TODAY]);
});

test("today's observation needs no earlier dates; latest wins identical ties", async () => {
	const { env, reads } = makeEnv({
		latest: makeRecord(),
		[TODAY]: makeRecord(),
		[dayKey(1)]: makeRecord(),
	});
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	assert.equal(response.status, 200);
	assert.equal((await response.json()).fallback, false);
	assert.deepEqual(reads, ["latest", TODAY]);
});

test("convert USD->MXN keeps full precision and reports asOf/fallback", async () => {
	const { env } = makeEnv({ latest: makeRecord() });
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN&amount=45");

	assert.equal(response.status, 200);
	assertCors(response);
	const body = await jsonBody(response);
	assert.deepEqual(body, {
		from: "USD",
		to: "MXN",
		amount: 45,
		rate: 17.5,
		converted: 787.5,
		asOf: "2026-12-27",
		fetchedAt: "2026-12-27T11:00:00.000Z",
		source: "exchangerate-api",
		sourceUpdated: "Sun, 27 Dec 2026 10:00:00 +0000",
		fallback: false,
	});
	assert.deepEqual(Object.keys(body).sort(), [...EXPECTED_CONVERT_KEYS].sort());
});

test("convert amount defaults to 1", async () => {
	const { env } = makeEnv({ latest: makeRecord() });
	const response = await call(env, "GET", "/v1/convert?from=USD&to=EUR");
	const body = await jsonBody(response);
	assert.equal(response.status, 200);
	assert.equal(body.amount, 1);
	assert.equal(body.rate, 0.92);
	assert.equal(body.converted, 0.92);
});

test("convert reverse and cross rates divide through USD", async () => {
	const { env } = makeEnv({ latest: makeRecord() });

	const reverse = await call(env, "GET", "/v1/convert?from=MXN&to=USD&amount=17.5");
	const reverseBody = await jsonBody(reverse);
	const expectedReverseRate = 1 / 17.5;
	assert.equal(reverseBody.rate, expectedReverseRate);
	assert.equal(reverseBody.converted, 17.5 * expectedReverseRate);

	const cross = await call(env, "GET", "/v1/convert?from=MXN&to=CAD&amount=100");
	const crossBody = await jsonBody(cross);
	assert.equal(crossBody.rate, 1.37 / 17.5);
	assert.equal(crossBody.converted, 100 * (1.37 / 17.5));

	const same = await call(env, "GET", "/v1/convert?from=CAD&to=CAD&amount=7");
	const sameBody = await jsonBody(same);
	assert.equal(sameBody.rate, 1);
	assert.equal(sameBody.converted, 7);
});

test("convert does not round display values", async () => {
	const rates = { MXN: 17.123456789012345, CAD: 1.3700000000000001, EUR: 0.9200000000000001 };
	const { env } = makeEnv({ latest: makeRecord({ rates }) });
	const response = await call(env, "GET", "/v1/convert?from=MXN&to=CAD&amount=3");
	const body = await jsonBody(response);
	const expectedRate = rates.CAD / rates.MXN;
	assert.equal(body.rate, expectedRate);
	assert.equal(body.converted, 3 * expectedRate);
});

test("convert marks fallback when the provider timestamp is missing", async () => {
	const legacy = makeRecord({ sourceUpdated: null });
	const { env } = makeEnv({ latest: legacy });
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	const body = await jsonBody(response);
	assert.equal(response.status, 200);
	assert.equal(body.sourceUpdated, null);
	assert.equal(body.asOf, "2026-12-27");
	assert.equal(body.fallback, true);
});

test("convert marks fallback when asOf is before today UTC", async () => {
	const record = makeRecord({
		lastUpdated: "2026-12-27T00:30:00.000Z",
		sourceUpdated: "Sat, 26 Dec 2026 23:50:00 +0000",
	});
	const { env } = makeEnv({ latest: record });
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	const body = await jsonBody(response);
	assert.equal(response.status, 200);
	assert.equal(body.asOf, "2026-12-26");
	assert.equal(body.fallback, true);
});

test("convert marks fallback when a dated copy replaces latest", async () => {
	const { env } = makeEnv({ [TODAY]: makeRecord() });
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	const body = await jsonBody(response);
	assert.equal(response.status, 200);
	assert.equal(body.asOf, "2026-12-27");
	assert.equal(body.fallback, true);
});

test("invalid convert queries answer 400 with the exact static code and no reads", async () => {
	const cases = [
		["/v1/convert?from=USD&to=MXN&bogus=1", "invalid_query"],
		["/v1/convert?from=USD&from=MXN&to=MXN", "invalid_query"],
		["/v1/convert?from=USD&to=MXN&amount=1&amount=2", "invalid_query"],
		["/v1/convert?from=usd&to=MXN", "invalid_currency"],
		["/v1/convert?to=MXN", "invalid_currency"],
		["/v1/convert?from=USD", "invalid_currency"],
		["/v1/convert?from=USD&to=GBP", "invalid_currency"],
		["/v1/convert?from=USD%20&to=MXN", "invalid_currency"],
		["/v1/convert?from=USD&to=MXN&amount=-1", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=1e3", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=1E3", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=1.1234567", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=1234567890123", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=.5", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=5.", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=abc", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=0x10", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=%2B1", "invalid_amount"],
		["/v1/convert?from=USD&to=MXN&amount=1%2C5", "invalid_amount"],
	];
	for (const [path, code] of cases) {
		const { env, reads } = makeEnv({ latest: makeRecord() });
		const response = await call(env, "GET", path);
		await assertError(response, 400, code);
		assert.deepEqual(reads, [], path);
	}
});

test("convert accepts the exact amount boundaries", async () => {
	const accepted = ["0", "0.0", "45", "123456789012", "0.000001", "123456789012.123456", "000045"];
	for (const amount of accepted) {
		const { env } = makeEnv({ latest: makeRecord() });
		const response = await call(env, "GET", `/v1/convert?from=USD&to=MXN&amount=${amount}`);
		assert.equal(response.status, 200, amount);
		const body = await jsonBody(response);
		assert.equal(body.amount, Number(amount), amount);
		assert.equal(body.converted, Number(amount) * 17.5, amount);
	}
});

test("convert rejects an impossible numeric result with 503", async () => {
	const { env, reads } = makeEnv({
		latest: makeRecord({ rates: { MXN: 1e300, CAD: 1.37, EUR: 0.92 } }),
	});
	const response = await call(env, "GET", "/v1/convert?from=USD&to=MXN&amount=123456789012");
	await assertError(response, 503, "rates_unavailable");
	assert.ok(reads.length > 0);
});

test("convert rejects a non-finite cross rate with 503", async () => {
	const { env } = makeEnv({
		latest: makeRecord({ rates: { MXN: 1e300, CAD: 1.37, EUR: 1e-300 } }),
	});
	const response = await call(env, "GET", "/v1/convert?from=EUR&to=MXN");
	await assertError(response, 503, "rates_unavailable");
});

test("missing latest and no dated copies answer 503 after at most five reads", async () => {
	const { env, reads } = makeEnv({});
	const latest = await call(env, "GET", "/latest");
	await assertError(latest, 503, "rates_unavailable");
	assert.deepEqual(reads, ["latest", dayKey(0), dayKey(1), dayKey(2), dayKey(3)]);

	const convert = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	await assertError(convert, 503, "rates_unavailable");
});

test("72h inclusive, ±1ms, for provider, fetch and legacy records", async () => {
	for (const delta of [-1, 0, 1]) {
		const stamp = new Date(NOW - WINDOW + delta).toISOString();
		for (const record of [
			makeRecord({ lastUpdated: stamp, sourceUpdated: stamp }),
			makeRecord({ lastUpdated: stamp, sourceUpdated: null }),
			makeRecord({ sourceUpdated: stamp }),
		]) {
			for (const path of ["/latest", "/v1/convert?from=USD&to=MXN"]) {
				const { env } = makeEnv({ latest: record });
				const response = await call(env, "GET", path);
				if (delta < 0) await assertError(response, 503, "rates_unavailable");
				else {
					assert.equal(response.status, 200);
					assert.equal(cacheMaxAge(response), 0);
				}
			}
		}
	}
});

test("a quote expiring during KV reads is unavailable at response time", async (t) => {
	const record = makeRecord({ sourceUpdated: new Date(NOW - WINDOW).toISOString() });
	let now = NOW;
	t.mock.method(Date, "now", () => now);
	const env = { FX: { async get(key) {
		now = NOW + 1;
		return key === "latest" ? JSON.stringify(record) : null;
	} } };
	await assertError(await readRates(new Request("https://fx.example/v1/convert?from=USD&to=MXN"), env),
		503, "rates_unavailable");
});

test("a stale provider timestamp invalidates a freshly fetched record", async () => {
	const record = makeRecord({
		lastUpdated: new Date(NOW - HOUR).toISOString(),
		sourceUpdated: new Date(NOW - WINDOW - HOUR).toISOString(),
	});
	const { env } = makeEnv({ latest: record });
	await assertError(await call(env, "GET", "/latest"), 503, "rates_unavailable");
});

test("the best observation can be in a newer copy on the same fetch day as latest", async () => {
	for (const day of [TODAY, dayKey(1), dayKey(2)]) {
		const latest = makeRecord({ lastUpdated: `${day}T11:00:00Z`, sourceUpdated: `${day}T07:00:00Z` });
		const newer = makeRecord({ lastUpdated: `${day}T10:00:00Z`, sourceUpdated: `${day}T09:00:00Z` });
		const { env } = makeEnv({ latest, [day]: newer });
		const result = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
		const quote = await result.json();
		assert.equal(quote.fetchedAt, newer.last_updated);
		assert.equal(quote.sourceUpdated, newer.source_updated);
		assert.equal(quote.fallback, true);
	}
});

test("a fetch today cannot mask a newer observation from yesterday", async () => {
	const latest = makeRecord({ sourceUpdated: `${dayKey(2)}T23:00:00Z` });
	const newer = makeRecord({ lastUpdated: `${dayKey(1)}T11:00:00Z`, sourceUpdated: `${dayKey(1)}T01:00:00Z` });
	const { env, reads } = makeEnv({ latest, [dayKey(1)]: newer });
	assert.deepEqual(await (await call(env, "GET", "/latest")).json(), newer);
	assert.deepEqual(reads, ["latest", TODAY, dayKey(1)]);
});

test("a later fetch breaks observation ties; a failed comparison read preserves usable latest", async () => {
	const latest = makeRecord();
	const copy = makeRecord({ lastUpdated: `${TODAY}T11:45:00Z` });
	for (const failed of [true, false]) {
		const { env } = makeEnv({ latest, [TODAY]: copy }, { failKeys: failed ? [TODAY] : [] });
		const quote = await (await call(env, "GET", "/v1/convert?from=USD&to=MXN")).json();
		assert.equal(quote.fetchedAt, (failed ? latest : copy).last_updated);
		assert.equal(quote.fallback, !failed);
	}
});

test("malformed latest falls back to the exact dated record for today", async () => {
	const todayRecord = makeRecord({
		lastUpdated: "2026-12-27T11:30:00.000Z",
		sourceUpdated: "Sun, 27 Dec 2026 11:00:00 +0000",
	});
	const { env, reads } = makeEnv({ latest: "{not json", [TODAY]: todayRecord });

	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	// parseRecord sanitizes source_updated unchanged.
	assert.deepEqual(await jsonBody(response), makeRecord({
		lastUpdated: "2026-12-27T11:30:00.000Z",
		sourceUpdated: "Sun, 27 Dec 2026 11:00:00 +0000",
	}));
	assert.equal(reads[0], "latest");
	assert.ok(reads.includes(TODAY));

	const convert = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	const convertBody = await jsonBody(convert);
	assert.equal(convert.status, 200);
	assert.equal(convertBody.fallback, true);
	assert.equal(convertBody.asOf, "2026-12-27");
});

test("latest read failure is recoverable through the dated keys", async () => {
	const { env, reads } = makeEnv(
		{ [TODAY]: makeRecord() },
		{ failKeys: ["latest"] },
	);
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	assert.deepEqual(await jsonBody(response), makeRecord());
	assert.equal(reads[0], "latest");
});

test("bad dated candidates are skipped, never served", async () => {
	const badDay = dayKey(1);
	const tomorrow = dayKey(-1);
	const goodDay = dayKey(2);
	const { env } = makeEnv({
		latest: "{}",
		[TODAY]: "{broken",
		[badDay]: makeRecord({ lastUpdated: `${tomorrow}T11:00:00.000Z` }),
		[goodDay]: makeRecord({
			lastUpdated: `${goodDay}T11:00:00.000Z`,
			sourceUpdated: `${goodDay}T10:00:00.000Z`,
		}),
	});
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	const body = await jsonBody(response);
	assert.equal(body.last_updated, `${goodDay}T11:00:00.000Z`);
});

test("dated selection is newest by provider timestamp", async () => {
	const yesterday = dayKey(1);
	const twoDays = dayKey(2);
	const { env } = makeEnv({
		[TODAY]: null,
		[yesterday]: makeRecord({
			lastUpdated: `${yesterday}T20:00:00.000Z`,
			sourceUpdated: `${yesterday}T19:00:00.000Z`,
		}),
		[twoDays]: makeRecord({
			lastUpdated: `${twoDays}T23:00:00.000Z`,
			sourceUpdated: `${twoDays}T23:00:00.000Z`,
		}),
	});
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	assert.equal((await jsonBody(response)).last_updated, `${yesterday}T20:00:00.000Z`);
});

test("a valid latest fetched before today yields to newer dated records", async () => {
	const twoDaysAgo = NOW - 2 * 24 * HOUR;
	const { env, reads } = makeEnv({
		latest: makeRecord({
			lastUpdated: new Date(twoDaysAgo).toISOString(),
			sourceUpdated: new Date(twoDaysAgo).toISOString(),
		}),
		[TODAY]: makeRecord({
			lastUpdated: new Date(NOW - HOUR).toISOString(),
			sourceUpdated: new Date(NOW - 2 * HOUR).toISOString(),
		}),
	});
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	const body = await jsonBody(response);
	assert.equal(body.last_updated, new Date(NOW - HOUR).toISOString());
	assert.deepEqual(reads, ["latest", TODAY]);
});

test("a same-day dated copy recovers a stale-provider latest", async () => {
	const stale = makeRecord({
		lastUpdated: new Date(NOW - HOUR).toISOString(),
		sourceUpdated: new Date(NOW - WINDOW - HOUR).toISOString(),
	});
	const good = makeRecord({
		lastUpdated: new Date(NOW - 2 * HOUR).toISOString(),
		sourceUpdated: new Date(NOW - 3 * HOUR).toISOString(),
	});
	const { env } = makeEnv({ latest: stale, [TODAY]: good });
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	assert.equal((await jsonBody(response)).last_updated, good.last_updated);

	const convert = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	assert.equal((await jsonBody(convert)).fallback, true);
});

test("dated history serves exactly the requested record with no age limit", async () => {
	const record = makeRecord({
		lastUpdated: "2026-12-20T05:00:00.000Z",
		sourceUpdated: "2026-12-20T04:00:00.000Z",
	});
	for (const path of ["/2026-12-20", "/2026-12-20/", "/2026-12-20////"]) {
		const { env, reads } = makeEnv({ "2026-12-20": record });
		const response = await call(env, "GET", path);
		assert.equal(response.status, 200, path);
		assert.equal(cacheMaxAge(response), 900, path);
		assert.deepEqual(await jsonBody(response), record, path);
		assert.deepEqual(reads, ["2026-12-20"], path);
	}
});

test("dated history rejects impossible calendar dates with 400 and no reads", async () => {
	for (const path of [
		"/2026-02-30",
		"/2025-02-29",
		"/2024-04-31",
		"/2026-13-01",
		"/2026-00-10",
		"/0999-12-31",
		"/0000-01-01",
	]) {
		const { env, reads } = makeEnv({});
		const response = await call(env, "GET", path);
		await assertError(response, 400, "invalid_date");
		assert.deepEqual(reads, [], path);
	}
});

test("dated history accepts a real leap day but reports it absent", async () => {
	const { env, reads } = makeEnv({});
	await assertError(await call(env, "GET", "/2024-02-29"), 404, "not_found");
	assert.deepEqual(reads, ["2024-02-29"]);
});

test("non-date path shapes are unknown routes", async () => {
	for (const path of [
		"/2026-1-1",
		"/26-01-01",
		"/2026-01-01x",
		"/2026-01-01/02",
		"/foo",
		"/refresh",
		"/v1/convertx",
	]) {
		const { env, reads } = makeEnv({ latest: makeRecord() });
		await assertError(await call(env, "GET", path), 404, "not_found");
		assert.deepEqual(reads, [], path);
	}
});

test("absent dated record is 404, malformed or mismatched dated record is 503", async () => {
	const badJson = makeEnv({ "2026-12-20": "{broken" });
	await assertError(await call(badJson.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const mismatch = makeEnv({
		"2026-12-20": makeRecord({
			lastUpdated: "2026-12-19T05:00:00.000Z",
			sourceUpdated: "2026-12-19T04:00:00.000Z",
		}),
	});
	await assertError(await call(mismatch.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const wrongBase = makeEnv({ "2026-12-20": makeRecord({ baseCode: "EUR" }) });
	await assertError(await call(wrongBase.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const wrongSource = makeEnv({ "2026-12-20": makeRecord({ source: "other" }) });
	await assertError(await call(wrongSource.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const zeroRate = makeEnv({
		"2026-12-20": makeRecord({ rates: { MXN: 0, CAD: 1.37, EUR: 0.92 } }),
	});
	await assertError(await call(zeroRate.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const negativeRate = makeEnv({
		"2026-12-20": makeRecord({ rates: { MXN: 17.5, CAD: -1, EUR: 0.92 } }),
	});
	await assertError(await call(negativeRate.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const missingRate = makeEnv({
		"2026-12-20": makeRecord({ rates: { MXN: 17.5, CAD: 1.37 } }),
	});
	await assertError(await call(missingRate.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const future = makeEnv({
		"2026-12-27": makeRecord({
			lastUpdated: "2026-12-28T00:00:00.000Z",
			sourceUpdated: "2026-12-28T00:00:00.000Z",
		}),
	});
	await assertError(await call(future.env, "GET", "/2026-12-27"), 503, "rates_unavailable");

	const overflow = makeEnv({ "2026-12-20": '{"last_updated":"2026-12-20T05:00:00.000Z","base_code":"USD","source":"exchangerate-api","source_updated":null,"rates":{"MXN":1e999,"CAD":1.37,"EUR":0.92}}' });
	await assertError(await call(overflow.env, "GET", "/2026-12-20"), 503, "rates_unavailable");

	const absent = makeEnv({});
	await assertError(await call(absent.env, "GET", "/2026-12-20"), 404, "not_found");
});

test("dated storage failure answers 503", async () => {
	const { env } = makeEnv({ "2026-12-20": makeRecord() }, { failKeys: ["2026-12-20"] });
	await assertError(await call(env, "GET", "/2026-12-20"), 503, "rates_unavailable");
});

test("OPTIONS answers 204 without touching KV", async () => {
	for (const path of ["/", "/latest", "/v1/convert?from=USD&to=MXN", "/2026-12-20"]) {
		const { env, reads } = makeEnv({ latest: makeRecord() });
		const response = await call(env, "OPTIONS", path);
		assert.equal(response.status, 204, path);
		assert.equal(await response.text(), "", path);
		assert.equal(
			response.headers.get("access-control-allow-methods"),
			"GET, HEAD, OPTIONS",
			path,
		);
		assert.equal(response.headers.get("access-control-allow-origin"), "*", path);
		assert.equal(response.headers.get("access-control-allow-credentials"), null, path);
		assert.deepEqual(reads, [], path);
	}
});

test("OPTIONS on an unknown route is 404", async () => {
	const { env, reads } = makeEnv({});
	await assertError(await call(env, "OPTIONS", "/nope"), 404, "not_found");
	assert.deepEqual(reads, []);
});

test("non-GET/HEAD/OPTIONS methods answer 405 without reads", async () => {
	const cases = [
		["POST", "/latest"],
		["POST", "/"],
		["PUT", "/v1/convert?from=USD&to=MXN"],
		["DELETE", "/2026-12-20"],
		["POST", "/2026-02-30"],
	];
	for (const [method, path] of cases) {
		const { env, reads } = makeEnv({ latest: makeRecord() });
		const response = await call(env, method, path);
		assert.equal(response.status, 405, `${method} ${path}`);
		assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS");
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(await jsonBody(response).then((body) => body.error), "method_not_allowed");
		assert.deepEqual(reads, [], `${method} ${path}`);
	}
});

test("HEAD error responses stay bodyless", async () => {
	const { env } = makeEnv({});
	for (const [path, status] of [
		["/nope", 404],
		["/2026-02-30", 400],
		["/latest", 503],
		["/2026-12-20", 404],
	]) {
		const response = await call(env, "HEAD", path);
		assert.equal(response.status, status, path);
		assert.equal(await response.text(), "", path);
	}
});

test("errors always carry CORS and no-store", async () => {
	const { env } = makeEnv({});
	await assertError(await call(env, "GET", "/latest"), 503, "rates_unavailable");
	await assertError(await call(env, "GET", "/v1/convert?from=USD&to=MXN&amount=-1"), 400, "invalid_amount");
	await assertError(await call(env, "GET", "/2026-02-30"), 400, "invalid_date");
	await assertError(await call(env, "GET", "/nope"), 404, "not_found");
	await assertError(await call(env, "POST", "/latest"), 405, "method_not_allowed");
});

test("cache TTL stops at the next UTC midnight", async () => {
	const late = Date.UTC(2026, 11, 27, 23, 59, 30);
	const record = makeRecord({
		lastUpdated: "2026-12-27T23:59:00.000Z",
		sourceUpdated: "Sun, 27 Dec 2026 23:00:00 +0000",
	});
	const { env } = makeEnv({ latest: record });
	const response = await call(env, "GET", "/latest", late);
	assert.equal(response.status, 200);
	assert.equal(cacheMaxAge(response), 30);
});

test("latest/convert cache TTL never outlives the 72-hour window", async () => {
	const record = makeRecord({
		lastUpdated: new Date(NOW - 1000).toISOString(),
		sourceUpdated: new Date(NOW - (WINDOW - MINUTE)).toISOString(),
	});
	const { env } = makeEnv({ latest: record });
	const response = await call(env, "GET", "/latest");
	assert.equal(response.status, 200);
	assert.equal(cacheMaxAge(response), 60);

	const convert = await call(env, "GET", "/v1/convert?from=USD&to=MXN");
	assert.equal(cacheMaxAge(convert), 60);
});

test("dated cache has no freshness cap", async () => {
	const old = makeRecord({
		lastUpdated: "2026-12-01T05:00:00.000Z",
		sourceUpdated: "2026-12-01T04:00:00.000Z",
	});
	const { env } = makeEnv({ "2026-12-01": old });
	const response = await call(env, "GET", "/2026-12-01");
	assert.equal(response.status, 200);
	assert.equal(cacheMaxAge(response), 900);
});
