/**
 * TomTom Traffic Flow behind one global cache and one global daily cap.
 *
 * The pure part of the Integrations Worker: it takes a SQL-like store (`exec(query, ...bindings)`),
 * a fetch function and a clock, so the behaviour is testable without workerd. The Durable Object in
 * index.js is a thin shell around `flowTraffic`.
 */
export const FRESH_MS = 5 * 60 * 1000;
export const DAILY_CAP = 2000;
export const MAX_POINTS = 8;
export const TIMEOUT_MS = 8000;

export const SCHEMA = [
	"CREATE TABLE IF NOT EXISTS flow (point TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL)",
	"CREATE TABLE IF NOT EXISTS calls (day TEXT PRIMARY KEY, count INTEGER NOT NULL)",
];

const SOURCE = "TomTom Flow";
const ATTRIBUTION_URL = "https://www.tomtom.com/legal/copyrights/";
const EMPTY_FIELDS = {
	currentSpeedKph: null,
	freeFlowSpeedKph: null,
	currentTravelTimeS: null,
	freeFlowTravelTimeS: null,
	confidence: null,
	roadClosure: null,
	frc: null,
};

function round5(value) {
	const rounded = Math.round(value * 1e5) / 1e5;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function finiteOrBoolean(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "boolean") return value;
	return null;
}

function compact(flowSegmentData) {
	const data = flowSegmentData && typeof flowSegmentData === "object" ? flowSegmentData : {};
	return {
		currentSpeedKph: finiteOrBoolean(data.currentSpeed),
		freeFlowSpeedKph: finiteOrBoolean(data.freeFlowSpeed),
		currentTravelTimeS: finiteOrBoolean(data.currentTravelTime),
		freeFlowTravelTimeS: finiteOrBoolean(data.freeFlowTravelTime),
		confidence: finiteOrBoolean(data.confidence),
		roadClosure: finiteOrBoolean(data.roadClosure),
		frc: finiteOrBoolean(data.frc),
	};
}

function selected(value) {
	// Keep only the compact shape, even if a stored body came from an older shape.
	const data = value && typeof value === "object" ? value : {};
	return {
		currentSpeedKph: finiteOrBoolean(data.currentSpeedKph),
		freeFlowSpeedKph: finiteOrBoolean(data.freeFlowSpeedKph),
		currentTravelTimeS: finiteOrBoolean(data.currentTravelTimeS),
		freeFlowTravelTimeS: finiteOrBoolean(data.freeFlowTravelTimeS),
		confidence: finiteOrBoolean(data.confidence),
		roadClosure: finiteOrBoolean(data.roadClosure),
		frc: finiteOrBoolean(data.frc),
	};
}

function toRows(result) {
	if (!result) return [];
	if (typeof result.toArray === "function") return result.toArray();
	return Array.from(result);
}

function dayOf(ms) {
	return new Date(ms).toISOString().slice(0, 10);
}

function validatePoints(points) {
	if (!Array.isArray(points) || points.length < 1 || points.length > MAX_POINTS) {
		throw new TypeError(`points must be an array of 1 to ${MAX_POINTS} locations.`);
	}
	return points.map((point) => {
		if (!point || typeof point !== "object") {
			throw new TypeError("Each point must be an object with finite lat and lon.");
		}
		const { lat, lon } = point;
		if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
			throw new TypeError("Each point must have a finite lat between -90 and 90.");
		}
		if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
			throw new TypeError("Each point must have a finite lon between -180 and 180.");
		}
		return { lat: round5(lat), lon: round5(lon) };
	});
}

function storedRow(sql, key) {
	const row = toRows(sql.exec("SELECT body, fetched_at FROM flow WHERE point = ?", key))[0] ?? null;
	if (!row) return null;
	let body;
	try {
		body = JSON.parse(row.body);
	} catch {
		return null;
	}
	const fetchedAt = Number(row.fetched_at);
	if (!Number.isFinite(fetchedAt)) return null;
	return { fetchedAt: new Date(fetchedAt).toISOString(), fetched_at: fetchedAt, fields: selected(body) };
}

function callsToday(sql, day) {
	const row = toRows(sql.exec("SELECT count FROM calls WHERE day = ?", day))[0] ?? null;
	return row ? Number(row.count) || 0 : 0;
}

function incrementCalls(sql, day, now) {
	const row = toRows(sql.exec("SELECT count FROM calls WHERE day = ?", day))[0] ?? null;
	if (!row) {
		const cutoff = dayOf(now - 7 * 24 * 60 * 60 * 1000);
		sql.exec("DELETE FROM calls WHERE day < ?", cutoff);
		sql.exec("INSERT INTO calls (day, count) VALUES (?, 1)", day);
		return;
	}
	const next = (Number(row.count) || 0) + 1;
	sql.exec("UPDATE calls SET count = ? WHERE day = ?", next, day);
}

function answerPoint(point, state, row, reason) {
	return {
		lat: point.lat,
		lon: point.lon,
		state,
		fetchedAt: row ? row.fetchedAt : null,
		reason,
		...(row ? row.fields : EMPTY_FIELDS),
	};
}

function endpoint(apiKey, point) {
	return `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?key=${encodeURIComponent(apiKey)}&point=${point.lat},${point.lon}&unit=KMPH&openLr=false`;
}

/**
 * Serve traffic flow for validated points. Never returns, throws or logs the API key or request URL.
 */
export async function flowTraffic({
	points,
	sql,
	fetch: fetchImpl = globalThis.fetch,
	now = Date.now(),
	apiKey,
	warn = console.warn,
}) {
	const validated = validatePoints(points);
	const key = typeof apiKey === "string" ? apiKey.trim() : "";
	const day = dayOf(now);
	const unique = new Map();
	for (const point of validated) {
		const pointKey = `${point.lat},${point.lon}`;
		if (!unique.has(pointKey)) unique.set(pointKey, { pointKey, point, row: storedRow(sql, pointKey) });
	}

	const resolve = async ({ point, row }) => {
		if (row && now - row.fetched_at < FRESH_MS) {
			return answerPoint(point, "live", row, null);
		}
		const fallback = (reason) => answerPoint(point, row ? "stale" : "unknown", row, reason);
		if (!key) return fallback("the traffic source is not configured");
		if (callsToday(sql, day) >= DAILY_CAP) return fallback("the daily traffic allowance is used up");
		incrementCalls(sql, day, now);

		let response;
		try {
			response = await fetchImpl(endpoint(key, point), { signal: AbortSignal.timeout(TIMEOUT_MS) });
		} catch (error) {
			warn(error?.name ?? "Error");
			return fallback("the traffic source could not be reached");
		}
		if (!response || !response.ok) {
			const status = response?.status;
			if (status !== undefined) warn(`HTTP ${status}`);
			return fallback(`the traffic source answered HTTP ${status ?? "an error"}`);
		}
		let payload;
		try {
			payload = await response.json();
		} catch (error) {
			warn(error?.name ?? "Error");
			return fallback("the traffic source answered with unreadable data");
		}
		const segment = payload?.flowSegmentData;
		if (!segment || typeof segment !== "object") {
			return fallback("the traffic source answered with unreadable data");
		}
		const fields = compact(segment);
		sql.exec(
			"INSERT INTO flow (point, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(point) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at",
			`${point.lat},${point.lon}`,
			JSON.stringify(fields),
			now,
		);
		return answerPoint(point, "live", { fetchedAt: new Date(now).toISOString(), fields }, null);
	};

	const resolved = new Map();
	await Promise.all(
		[...unique.values()].map(async (entry) => {
			resolved.set(entry.pointKey, await resolve(entry));
		}),
	);

	return {
		source: SOURCE,
		attributionUrl: ATTRIBUTION_URL,
		points: validated.map((point) => ({ ...resolved.get(`${point.lat},${point.lon}`) })),
	};
}
