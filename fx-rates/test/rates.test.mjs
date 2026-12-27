import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecord, observedDay, refresh } from "../src/rates.mjs";

const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const SECRET = "test-secret-key-123";
const realFetch = globalThis.fetch;

function validRecord(overrides = {}) {
	return {
		last_updated: "2026-12-27T11:00:00.000Z",
		base_code: "USD",
		rates: { MXN: 17.25, CAD: 1.37, EUR: 0.91 },
		source: "exchangerate-api",
		source_updated: "Sun, 27 Dec 2026 00:00:01 +0000",
		...overrides,
		...(overrides.rates ? { rates: overrides.rates } : {}),
	};
}

function fakeEnv({ secret = SECRET, records = {}, secretError = null, getError = null, putError = null } = {}) {
	const map = new Map(Object.entries(records));
	const puts = [];
	return {
		map,
		puts,
		env: {
			EXCHANGE_RATE_API_KEY: {
				async get() {
					if (secretError) throw secretError;
					return secret;
				},
			},
			FX: {
				async get(key) {
					if (getError) throw getError;
					return map.has(key) ? map.get(key) : null;
				},
				async put(key, value) {
					if (putError) throw putError;
					puts.push(key);
					map.set(key, value);
				},
			},
		},
	};
}

function providerBody(overrides = {}) {
	return {
		result: "success",
		base_code: "USD",
		conversion_rates: { MXN: 17.3, CAD: 1.38, EUR: 0.92, GBP: 0.79, JPY: 150 },
		time_last_update_utc: "Sun, 27 Dec 2026 00:00:01 +0000",
		...overrides,
	};
}

function httpResponse(body, { ok = true, status = 200 } = {}) {
	return { ok, status, async json() { return body; } };
}

async function withNow(ms, fn) {
	const original = Date.now;
	Date.now = () => ms;
	try {
		return await fn();
	} finally {
		Date.now = original;
	}
}

async function withFetch(impl, fn) {
	globalThis.fetch = impl;
	try {
		return await fn();
	} finally {
		globalThis.fetch = realFetch;
	}
}

// --- parseRecord -----------------------------------------------------------

test("parseRecord accepts an object and returns only the schema fields", () => {
	const input = validRecord({
		extra: "dropped",
		rates: { MXN: 17.25, CAD: 1.37, EUR: 0.91, GBP: 0.79 },
	});
	const parsed = parseRecord(input, NOW);
	assert.ok(parsed);
	assert.deepEqual(Object.keys(parsed).sort(), [
		"base_code",
		"last_updated",
		"rates",
		"source",
		"source_updated",
	]);
	assert.deepEqual(parsed.rates, { MXN: 17.25, CAD: 1.37, EUR: 0.91 });
	assert.equal(parsed.last_updated, input.last_updated);
	assert.equal(parsed.source_updated, input.source_updated);
	assert.equal(parsed.base_code, "USD");
	assert.equal(parsed.source, "exchangerate-api");
});

test("parseRecord accepts JSON text", () => {
	assert.ok(parseRecord(JSON.stringify(validRecord()), NOW));
});

test("parseRecord rejects malformed or non-object input", () => {
	for (const value of [null, undefined, 42, [], "", "{", "null", JSON.stringify([])]) {
		assert.equal(parseRecord(value, NOW), null);
	}
});

test("parseRecord accepts historic records despite the clock (no freshness rule)", () => {
	const old = validRecord({
		last_updated: "2020-01-01T00:00:00.000Z",
		source_updated: "2019-12-31T23:00:00Z",
	});
	assert.ok(parseRecord(old, NOW));
	assert.equal(parseRecord(old, NOW).last_updated, "2020-01-01T00:00:00.000Z");
});

test("parseRecord rejects a last_updated in the future", () => {
	assert.equal(parseRecord(validRecord({ last_updated: "2026-12-27T12:00:00.001Z" }), NOW), null);
	assert.ok(parseRecord(validRecord({ last_updated: "2026-12-27T12:00:00.000Z" }), NOW));
});

test("parseRecord only accepts canonical real ISO UTC last_updated", () => {
	const bad = [
		"not-a-date",
		"2026-02-30T00:00:00Z",
		"2026-12-27T24:00:00Z",
		"2026-12-27 00:00:00Z",
		"2026-12-27T00:00:00+01:00",
		"2026-12-27T00:00:00z",
		"2026-13-01T00:00:00Z",
		"2026-12-27T00:60:00Z",
		"2026-12-27T00:00:60Z",
		"2026-12-27T00:00Z",
		"",
	];
	for (const value of bad) {
		assert.equal(parseRecord(validRecord({ last_updated: value }), NOW), null, value);
	}
	assert.ok(parseRecord(validRecord({
		last_updated: "2026-12-27T00:00:00Z",
		source_updated: "Sat, 26 Dec 2026 23:00:01 +0000",
	}), NOW));
	assert.ok(parseRecord(validRecord({
		last_updated: "2026-12-27T00:00:01.123Z",
		source_updated: "Sat, 26 Dec 2026 23:00:01 +0000",
	}), NOW));
});

test("parseRecord enforces the matching storage day when provided", () => {
	assert.ok(parseRecord(validRecord(), NOW, "2026-12-27"));
	assert.equal(parseRecord(validRecord(), NOW, "2026-12-26"), null);
	assert.equal(parseRecord(validRecord(), NOW, "2026-02-30"), null);
	assert.equal(parseRecord(validRecord(), NOW, "today"), null);
	// day null means latest, not a dated key.
	assert.ok(parseRecord(validRecord(), NOW, null));
});

test("parseRecord rejects non-numeric or non-positive rates", () => {
	const badRates = [
		{ MXN: 0, CAD: 1.37, EUR: 0.91 },
		{ MXN: -1, CAD: 1.37, EUR: 0.91 },
		{ MXN: Infinity, CAD: 1.37, EUR: 0.91 },
		{ MXN: NaN, CAD: 1.37, EUR: 0.91 },
		{ MXN: "17.25", CAD: 1.37, EUR: 0.91 },
		{ CAD: 1.37, EUR: 0.91 },
		{ MXN: 17.25, CAD: 1.37 },
		null,
	];
	for (const rates of badRates) {
		assert.equal(parseRecord(validRecord({ rates }), NOW), null);
	}
});

test("parseRecord requires USD base and exchangerate-api source", () => {
	assert.equal(parseRecord(validRecord({ base_code: "EUR" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source: "other" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source: undefined }), NOW), null);
});

test("parseRecord accepts a null legacy source_updated and observedDay falls back", () => {
	const legacy = validRecord({ source_updated: null, last_updated: "2026-12-27T11:00:00.000Z" });
	const parsed = parseRecord(legacy, NOW);
	assert.ok(parsed);
	assert.equal(parsed.source_updated, null);
	assert.equal(observedDay(parsed), "2026-12-27");
});

test("parseRecord validates a present source_updated as provider UTC", () => {
	assert.equal(parseRecord(validRecord({ source_updated: "2026-12-27T00:00:01Z" }), NOW)?.source_updated, "2026-12-27T00:00:01Z");
	assert.equal(parseRecord(validRecord({ source_updated: "Mon, 27 Dec 2026 00:00:01 +0000" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source_updated: "Sun, 27 Dec 2026 00:00:01 +0100" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source_updated: "Sun, 27 Dec 2026 25:00:01 +0000" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source_updated: "Sun, 32 Dec 2026 00:00:01 +0000" }), NOW), null);
	assert.equal(parseRecord(validRecord({ source_updated: 12345 }), NOW), null);
});

test("parseRecord rejects source_updated after last_updated", () => {
	assert.equal(
		parseRecord(
			validRecord({
				last_updated: "2026-12-27T00:00:00.000Z",
				source_updated: "Sun, 27 Dec 2026 00:00:01 +0000",
			}),
			NOW,
		),
		null,
	);
	const equal = validRecord({
		last_updated: "2026-12-27T00:00:01.000Z",
		source_updated: "Sun, 27 Dec 2026 00:00:01 +0000",
	});
	assert.ok(parseRecord(equal, NOW));
});

test("observedDay uses the provider timestamp and rejects unusable records", () => {
	assert.equal(observedDay({ source_updated: "Sun, 27 Dec 2026 00:00:01 +0000", last_updated: "2026-12-25T00:00:00Z" }), "2026-12-27");
	assert.equal(observedDay({ source_updated: "2026-12-26T23:59:59Z", last_updated: "2026-12-27T00:00:00Z" }), "2026-12-26");
	assert.equal(observedDay({ source_updated: null, last_updated: "2026-12-27T00:00:00Z" }), "2026-12-27");
	assert.equal(observedDay({ source_updated: "bogus", last_updated: "2026-12-27T00:00:00Z" }), null);
	assert.equal(observedDay(null), null);
	assert.equal(observedDay({}), null);
});

// --- refresh ---------------------------------------------------------------

test("refresh fetches, validates, and writes the dated copy before latest", async () => {
	const calls = [];
	const { env, map, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(
			async (url, options) => {
				calls.push({ url, options });
				return httpResponse(providerBody());
			},
			() => refresh(env),
		),
	);

	const stored = JSON.parse(map.get("2026-12-27"));
	assert.equal(stored.last_updated, "2026-12-27T12:00:00.000Z");
	assert.equal(stored.source_updated, "Sun, 27 Dec 2026 00:00:01 +0000");
	assert.equal(stored.base_code, "USD");
	assert.equal(stored.source, "exchangerate-api");
	assert.deepEqual(stored.rates, { MXN: 17.3, CAD: 1.38, EUR: 0.92 });
	assert.equal(map.get("latest"), map.get("2026-12-27"));
	assert.deepEqual(puts, ["2026-12-27", "latest"]);
	assert.equal(calls[0].options.redirect, "manual");
	assert.ok(calls[0].options.signal);
});

test("refresh rejects a provider observation older than 72 hours", async () => {
	const { env, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(
			async () => httpResponse(providerBody({ time_last_update_utc: "Wed, 23 Dec 2026 23:59:59 +0000" })),
			() => assert.rejects(refresh(env), /stale observation/),
		),
	);
	assert.deepEqual(puts, []);
});

test("refresh accepts exactly a 72-hour-old provider observation", async () => {
	const { env, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(
			async () => httpResponse(providerBody({ time_last_update_utc: "Thu, 24 Dec 2026 12:00:00 +0000" })),
			async () => {
				const record = await refresh(env);
				assert.equal(record.source_updated, "Thu, 24 Dec 2026 12:00:00 +0000");
			},
		),
	);
	assert.deepEqual(puts, ["2026-12-27", "latest"]);
});

test("refresh rejects an observation just beyond the 72-hour boundary", async () => {
	const { env, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(
			async () => httpResponse(providerBody({ time_last_update_utc: "2026-12-24T11:59:59.999Z" })),
			() => assert.rejects(refresh(env), /stale observation/),
		),
	);
	assert.deepEqual(puts, []);
});

test("refresh does not move latest backwards when the provider regresses", async () => {
	const existing = validRecord({
		last_updated: "2026-12-27T11:00:00.000Z",
		source_updated: "Sun, 27 Dec 2026 10:00:01 +0000",
	});
	const { env, map, puts } = fakeEnv({ records: { latest: JSON.stringify(existing) } });
	await withNow(NOW, () =>
		withFetch(
			async () => httpResponse(providerBody({ time_last_update_utc: "Sat, 26 Dec 2026 00:00:01 +0000" })),
			() => assert.rejects(refresh(env), /newer observation/),
		),
	);
	assert.equal(map.get("latest"), JSON.stringify(existing));
	assert.deepEqual(puts, []);
});

test("refresh protects newer observations in dated history even if latest is missing", async () => {
	for (const day of ["2026-12-27", "2026-12-26", "2026-12-25", "2026-12-24"]) {
		const original = JSON.stringify(validRecord({
			last_updated: `${day}T${day === "2026-12-27" ? "11" : "18"}:00:00Z`,
			source_updated: `${day}T${day === "2026-12-27" ? "10" : "17"}:00:00Z`,
		}));
		const { env, map, puts } = fakeEnv({ records: { [day]: original } });
		await withNow(NOW, () => withFetch(
			async () => httpResponse(providerBody({ time_last_update_utc: "2026-12-24T12:00:00Z" })),
			() => assert.rejects(refresh(env), /newer observation/),
		));
		assert.equal(map.get(day), original);
		assert.deepEqual(puts, []);
	}
});

test("refresh refuses to overwrite a concurrently fetched later record", async () => {
	const concurrent = validRecord({ last_updated: new Date(NOW + 1).toISOString() });
	const { env, puts } = fakeEnv({ records: { "2026-12-27": JSON.stringify(concurrent) } });
	await withNow(NOW, () => withFetch(
		async () => httpResponse(providerBody()),
		() => assert.rejects(refresh(env), /newer observation/),
	));
	assert.deepEqual(puts, []);
});

test("refresh repairs latest after a partial write; returns exactly what was written", async () => {
	const { env, map, puts } = fakeEnv({ records: { "2026-12-27": JSON.stringify(validRecord()) } });
	const result = await withNow(NOW, () => withFetch(
		async () => httpResponse(providerBody()), () => refresh(env),
	));
	assert.deepEqual(puts, ["2026-12-27", "latest"]);
	assert.deepEqual(result, JSON.parse(map.get("latest")));
	assert.equal(map.get("latest"), map.get("2026-12-27"));
});

test("refresh ignores malformed existing latest and still publishes", async () => {
	const { env, map, puts } = fakeEnv({ records: { latest: "not json" } });
	await withNow(NOW, () =>
		withFetch(async () => httpResponse(providerBody()), () => refresh(env)),
	);
	assert.deepEqual(puts, ["2026-12-27", "latest"]);
	assert.equal(JSON.parse(map.get("latest")).source_updated, "Sun, 27 Dec 2026 00:00:01 +0000");
});

test("refresh rejects provider HTTP errors without writing", async () => {
	const { env, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(async () => httpResponse({ error: "denied" }, { ok: false, status: 502 }), () =>
			assert.rejects(refresh(env), /provider HTTP 502/),
		),
	);
	assert.deepEqual(puts, []);
});

test("refresh rejects provider error, base, rate and timestamp problems", async () => {
	const bodies = [
		providerBody({ result: "error" }),
		providerBody({ base_code: "EUR" }),
		providerBody({ conversion_rates: { MXN: 17.3, CAD: 1.38 } }),
		providerBody({ conversion_rates: { MXN: 0, CAD: 1.38, EUR: 0.92 } }),
		providerBody({ conversion_rates: { MXN: "17.3", CAD: 1.38, EUR: 0.92 } }),
		providerBody({ time_last_update_utc: undefined }),
		providerBody({ time_last_update_utc: "Sun, 27 Dec 2026 00:00:01 +0100" }),
		providerBody({ time_last_update_utc: "Mon, 27 Dec 2026 00:00:01 +0000" }),
	];
	for (const body of bodies) {
		const { env, puts } = fakeEnv();
		await withNow(NOW, () =>
			withFetch(async () => httpResponse(body), () => assert.rejects(refresh(env), /provider rejected/)),
		);
		assert.deepEqual(puts, []);
	}
});

test("refresh rejects non-JSON provider responses without writing", async () => {
	const { env, puts } = fakeEnv();
	await withNow(NOW, () =>
		withFetch(
			async () => ({ ok: true, status: 200, async json() { throw new SyntaxError("bad body"); } }),
			() => assert.rejects(refresh(env), /provider rejected/),
		),
	);
	assert.deepEqual(puts, []);
});

test("refresh failures never expose the API key, URL or raw error", async () => {
	const leaking = `request failed for https://v6.exchangerate-api.com/v6/${SECRET}/latest/USD`;
	const { env, puts } = fakeEnv({ secretError: new Error(`store failed for ${SECRET}`) });
	await assert.rejects(refresh(env), (error) => {
		assert.equal(error.message, "fx-rates: credential unavailable");
		assert.ok(!error.message.includes(SECRET));
		assert.ok(!error.message.includes("https://"));
		return true;
	});
	assert.deepEqual(puts, []);

	const env2 = fakeEnv().env;
	await withNow(NOW, () =>
		withFetch(
			async () => { throw new Error(leaking); },
			() => assert.rejects(refresh(env2), (error) => {
				assert.equal(error.message, "fx-rates: provider unavailable");
				assert.ok(!error.message.includes(SECRET));
				assert.ok(!error.message.includes("v6"));
				return true;
			}),
		),
	);
});

test("refresh rejects a missing credential before fetching", async () => {
	const { env, puts } = fakeEnv({ secret: "" });
	let fetched = false;
	await withNow(NOW, () =>
		withFetch(
			async () => { fetched = true; return httpResponse(providerBody()); },
			() => assert.rejects(refresh(env), /credential unavailable/),
		),
	);
	assert.equal(fetched, false);
	assert.deepEqual(puts, []);
});

test("refresh fails without writing when a comparison read throws", async () => {
	for (const failed of ["latest", "2026-12-27", "2026-12-26"]) {
		const { env, map, puts } = fakeEnv();
		env.FX.get = async (key) => {
			if (key === failed) throw new Error("KV get failed at secret/path");
			return null;
		};
		await withNow(NOW, () => withFetch(
			async () => httpResponse(providerBody()),
			() => assert.rejects(refresh(env), /^Error: fx-rates: storage unavailable$/),
		));
		assert.deepEqual(puts, []);
		assert.equal(map.size, 0);
	}
});

test("refresh does not touch latest when the dated write fails", async () => {
	const { env, map, puts } = fakeEnv({ putError: new Error(`KV write failed ${SECRET}`) });
	await withNow(NOW, () =>
		withFetch(async () => httpResponse(providerBody()), () =>
			assert.rejects(refresh(env), (error) => {
				assert.equal(error.message, "fx-rates: storage unavailable");
				assert.ok(!error.message.includes(SECRET));
				return true;
			}),
		),
	);
	assert.deepEqual(puts, []);
	assert.equal(map.has("latest"), false);
});

test("refresh reports a safe error when the latest write fails after the dated copy", async () => {
	let putCount = 0;
	const { env, map, puts } = fakeEnv();
	env.FX.put = async (key, value) => {
		putCount += 1;
		if (key === "latest") throw new Error(`KV latest write failed ${SECRET}`);
		puts.push(key);
		map.set(key, value);
	};
	await withNow(NOW, () =>
		withFetch(async () => httpResponse(providerBody()), () =>
			assert.rejects(refresh(env), (error) => {
				assert.equal(error.message, "fx-rates: storage unavailable");
				assert.ok(!error.message.includes(SECRET));
				return true;
			}),
		),
	);
	assert.deepEqual(puts, ["2026-12-27"]);
	assert.ok(map.has("2026-12-27"));
	assert.equal(map.has("latest"), false);
	assert.equal(putCount, 2);
});
