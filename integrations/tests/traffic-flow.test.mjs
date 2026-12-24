import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { DAILY_CAP, FRESH_MS, MAX_POINTS, SCHEMA, flowTraffic } from "../src/traffic-flow.js";

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const TODAY = "2026-12-23";
const SECRET = "tomtom-secret-key-123";

function sqlStore() {
	const db = new DatabaseSync(":memory:");
	for (const statement of SCHEMA) db.exec(statement);
	return {
		db,
		exec(query, ...params) {
			if (/^\s*(SELECT|WITH)\b/i.test(query)) return db.prepare(query).all(...params);
			db.prepare(query).run(...params);
			return [];
		},
	};
}

function seedFlow(sql, point, fields, fetchedAt) {
	sql.exec(
		"INSERT INTO flow (point, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(point) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at",
		point,
		JSON.stringify(fields),
		fetchedAt,
	);
}

function seedCalls(sql, day, count) {
	sql.exec(
		"INSERT INTO calls (day, count) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET count = excluded.count",
		day,
		count,
	);
}

function callsFor(sql, day) {
	return sql.exec("SELECT count FROM calls WHERE day = ?", day)[0]?.count ?? 0;
}

function flowRow(sql, point) {
	return sql.exec("SELECT body, fetched_at FROM flow WHERE point = ?", point)[0] ?? null;
}

function mockFetch(respond) {
	const calls = [];
	const fn = async (url, init) => {
		calls.push({ url, init });
		return respond(url, init);
	};
	fn.calls = calls;
	return fn;
}

function segment(overrides = {}) {
	return {
		currentSpeed: 42,
		freeFlowSpeed: 55,
		currentTravelTime: 70,
		freeFlowTravelTime: 60,
		confidence: 0.9,
		roadClosure: false,
		frc: 3,
		...overrides,
	};
}

function stored(overrides = {}) {
	return {
		currentSpeedKph: 42,
		freeFlowSpeedKph: 55,
		currentTravelTimeS: 70,
		freeFlowTravelTimeS: 60,
		confidence: 0.9,
		roadClosure: false,
		frc: 3,
		...overrides,
	};
}

function okFetch(overrides) {
	return mockFetch(async () =>
		new Response(JSON.stringify({ flowSegmentData: segment(overrides) }), {
			status: 200,
			headers: { "content-type": "application/json" },
		}),
	);
}

test("a fresh stored row answers live without fetching", async () => {
	const sql = sqlStore();
	seedFlow(sql, "52.37,4.89", stored(), NOW - 60_000);
	const fetchImpl = mockFetch(() => {
		throw new Error("should not fetch a fresh row");
	});
	const result = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 0);
	assert.equal(result.source, "TomTom Flow");
	assert.equal(result.attributionUrl, "https://www.tomtom.com/legal/copyrights/");
	assert.equal(result.points.length, 1);
	const point = result.points[0];
	assert.equal(point.state, "live");
	assert.equal(point.reason, null);
	assert.equal(point.fetchedAt, new Date(NOW - 60_000).toISOString());
	assert.equal(point.currentSpeedKph, 42);
	assert.equal(point.freeFlowSpeedKph, 55);
	assert.equal(point.currentTravelTimeS, 70);
	assert.equal(point.freeFlowTravelTimeS, 60);
	assert.equal(point.confidence, 0.9);
	assert.equal(point.roadClosure, false);
	assert.equal(point.frc, 3);
	assert.equal(callsFor(sql, TODAY), 0);
});

test("a stale stored row under the cap fetches once, increments the count and answers live", async () => {
	const sql = sqlStore();
	seedFlow(sql, "52.37,4.89", stored({ currentSpeedKph: 10 }), NOW - FRESH_MS - 1);
	seedCalls(sql, "2026-12-15", 4);
	seedCalls(sql, "2026-12-16", 2);
	const fetchImpl = okFetch({ currentSpeed: 47 });
	const result = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 1);
	assert.equal(fetchImpl.calls[0].init.signal instanceof AbortSignal, true);
	assert.equal(callsFor(sql, TODAY), 1);
	assert.equal(callsFor(sql, "2026-12-15"), 0, "calls older than 7 days are removed");
	assert.equal(callsFor(sql, "2026-12-16"), 2, "calls 7 days old are kept");
	const point = result.points[0];
	assert.equal(point.state, "live");
	assert.equal(point.reason, null);
	assert.equal(point.fetchedAt, new Date(NOW).toISOString());
	assert.equal(point.currentSpeedKph, 47);
	assert.equal(flowRow(sql, "52.37,4.89").fetched_at, NOW);

	// The new row is fresh: the next call does not fetch again.
	const secondFetch = mockFetch(() => {
		throw new Error("should not fetch a fresh row");
	});
	const second = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: secondFetch,
		now: NOW + 1000,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(secondFetch.calls.length, 0);
	assert.equal(second.points[0].state, "live");
	assert.equal(callsFor(sql, TODAY), 1);
});

test("the daily cap stops all fetches and answers stale or unknown", async () => {
	const sql = sqlStore();
	seedFlow(sql, "52.37,4.89", stored({ currentSpeedKph: 12 }), NOW - FRESH_MS - 1);
	seedCalls(sql, TODAY, DAILY_CAP);
	const fetchImpl = mockFetch(() => {
		throw new Error("should not fetch at the cap");
	});
	const withRow = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 0);
	assert.equal(callsFor(sql, TODAY), DAILY_CAP);
	const stale = withRow.points[0];
	assert.equal(stale.state, "stale");
	assert.equal(stale.reason, "the daily traffic allowance is used up");
	assert.equal(stale.fetchedAt, new Date(NOW - FRESH_MS - 1).toISOString());
	assert.equal(stale.currentSpeedKph, 12);

	const withoutRow = await flowTraffic({
		points: [{ lat: 51.5, lon: -0.12 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 0);
	const unknown = withoutRow.points[0];
	assert.equal(unknown.state, "unknown");
	assert.equal(unknown.reason, "the daily traffic allowance is used up");
	assert.equal(unknown.fetchedAt, null);
	assert.equal(unknown.currentSpeedKph, null);
	assert.equal(unknown.freeFlowSpeedKph, null);
	assert.equal(unknown.currentTravelTimeS, null);
	assert.equal(unknown.freeFlowTravelTimeS, null);
	assert.equal(unknown.confidence, null);
	assert.equal(unknown.roadClosure, null);
	assert.equal(unknown.frc, null);
});

test("a TomTom 403 answers stale with a reason and never exposes the key or URL", async () => {
	const sql = sqlStore();
	seedFlow(sql, "52.37,4.89", stored({ currentSpeedKph: 9 }), NOW - FRESH_MS - 1);
	const warnings = [];
	const fetchImpl = mockFetch(async () => new Response("forbidden", { status: 403 }));
	const result = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: (line) => warnings.push(String(line)),
	});
	assert.equal(fetchImpl.calls.length, 1);
	assert.equal(callsFor(sql, TODAY), 1);
	assert.equal(result.points[0].state, "stale");
	assert.equal(result.points[0].reason, "the traffic source answered HTTP 403");
	assert.equal(result.points[0].currentSpeedKph, 9);
	const output = `${JSON.stringify(result)}\n${warnings.join("\n")}`;
	assert.equal(output.includes(SECRET), false);
	assert.equal(output.includes("api.tomtom.com"), false);
	assert.equal(warnings.includes("HTTP 403"), true);
});

test("a missing key makes no fetch and answers unknown", async () => {
	const sql = sqlStore();
	const fetchImpl = mockFetch(() => {
		throw new Error("should not fetch without a key");
	});
	const result = await flowTraffic({
		points: [{ lat: 52.37, lon: 4.89 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: undefined,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 0);
	assert.equal(callsFor(sql, TODAY), 0);
	const point = result.points[0];
	assert.equal(point.state, "unknown");
	assert.equal(point.fetchedAt, null);
	assert.equal(point.reason, "the traffic source is not configured");
	assert.equal(point.currentSpeedKph, null);
	assert.equal(point.roadClosure, null);
});

test("invalid input throws TypeError", async () => {
	const sql = sqlStore();
	const fetchImpl = okFetch();
	const badInputs = [
		[],
		Array.from({ length: MAX_POINTS + 1 }, () => ({ lat: 1, lon: 1 })),
		[{ lat: Number.NaN, lon: 1 }],
		[{ lat: 91, lon: 1 }],
	];
	for (const points of badInputs) {
		await assert.rejects(
			flowTraffic({ points, sql, fetch: fetchImpl, now: NOW, apiKey: SECRET, warn: () => {} }),
			(error) => {
				assert.ok(error instanceof TypeError);
				assert.equal(error.message.endsWith("."), true, "one sentence");
				return true;
			},
		);
	}
	assert.equal(fetchImpl.calls.length, 0);
});

test("duplicate points in one call are fetched once", async () => {
	const sql = sqlStore();
	const fetchImpl = okFetch();
	const result = await flowTraffic({
		points: [
			{ lat: 52.123456, lon: 4.7654321 },
			{ lat: 52.1234561, lon: 4.7654324 },
		],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(fetchImpl.calls.length, 1);
	assert.equal(callsFor(sql, TODAY), 1);
	assert.equal(result.points.length, 2);
	assert.equal(result.points[0].state, "live");
	assert.equal(result.points[1].state, "live");
	assert.equal(result.points[0].lat, 52.12346);
	assert.equal(result.points[1].lon, 4.76543);
});

test("coordinates are rounded to 5 decimals in keys, the request and the answer", async () => {
	const sql = sqlStore();
	const fetchImpl = okFetch();
	const result = await flowTraffic({
		points: [{ lat: 52.1234567, lon: 4.7654321 }],
		sql,
		fetch: fetchImpl,
		now: NOW,
		apiKey: SECRET,
		warn: () => {},
	});
	assert.equal(result.points[0].lat, 52.12346);
	assert.equal(result.points[0].lon, 4.76543);
	assert.equal(fetchImpl.calls[0].url.includes("point=52.12346,4.76543"), true);
	assert.notEqual(flowRow(sql, "52.12346,4.76543"), null);
});
