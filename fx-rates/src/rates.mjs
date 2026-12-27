// Lower-level data logic for the shared fx-rates Worker.
//
// Records keep the existing KV schema:
//   {"last_updated": ISO, "base_code": "USD",
//    "rates": {"MXN": .., "CAD": .., "EUR": ..},
//    "source": "exchangerate-api", "source_updated": "<provider timestamp>"}
//
// `source_updated` is the provider's observation time. It is normally an RFC
// 2822 UTC timestamp ("Sun, 27 Dec 2026 00:00:01 +0000") and may also be an
// ISO UTC timestamp. Legacy KV records written before the value was captured
// may carry null; those are readable, but a refresh must always produce one.

export const WANTED = ["MXN", "CAD", "EUR"];
const PROVIDER_HOST = "https://v6.exchangerate-api.com/v6";
const FETCH_TIMEOUT_MS = 8000;
export const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_OBSERVATION_MS = 3 * DAY_MS;

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const RFC_UTC =
	/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) \+0000$/;
const MONTHS = {
	Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
	Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function utcMs(year, month, day, hour, minute, second, milli) {
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	if (hour > 23 || minute > 59 || second > 59 || milli > 999) return null;
	const ms = Date.UTC(year, month - 1, day, hour, minute, second, milli);
	const d = new Date(ms);
	if (
		d.getUTCFullYear() !== year ||
		d.getUTCMonth() !== month - 1 ||
		d.getUTCDate() !== day ||
		d.getUTCHours() !== hour ||
		d.getUTCMinutes() !== minute ||
		d.getUTCSeconds() !== second ||
		d.getUTCMilliseconds() !== milli
	) {
		return null;
	}
	return ms;
}

/** Parse a full, real ISO UTC timestamp (trailing Z, no offset). */
function parseIsoUtc(value) {
	if (typeof value !== "string") return null;
	const m = ISO_UTC.exec(value);
	if (!m) return null;
	const milli = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
	return utcMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), milli);
}

/** Parse the provider's real RFC 2822 UTC timestamp ("Sun, 27 Dec 2026 00:00:01 +0000"). */
function parseRfcUtc(value) {
	if (typeof value !== "string") return null;
	const m = RFC_UTC.exec(value);
	if (!m) return null;
	const month = MONTHS[m[3]];
	const ms = utcMs(Number(m[4]), month, Number(m[2]), Number(m[5]), Number(m[6]), Number(m[7]), 0);
	if (ms === null) return null;
	const weekday = new Date(ms).getUTCDay();
	if (WEEKDAYS[weekday] !== m[1]) return null;
	return ms;
}

/** A provider observation timestamp: RFC 2822 UTC or ISO UTC. */
function parseProviderTimestamp(value) {
	return parseIsoUtc(value) ?? parseRfcUtc(value);
}

export function utcDay(ms) {
	return new Date(ms).toISOString().slice(0, 10);
}

function finitePositive(value) {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Sanitize a KV record. Returns the exact stored shape or null.
 *
 * @param {string|object} value JSON text or object
 * @param {number} nowMs rejects timestamps in the future
 * @param {string|null} day when given, must be the last_updated storage day
 */
export function parseRecord(value, nowMs = Date.now(), day = null) {
	let raw = value;
	if (typeof raw === "string") {
		try {
			raw = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

	const now = Number.isFinite(nowMs) ? nowMs : Date.now();
	const lastUpdatedMs = parseIsoUtc(raw.last_updated);
	if (lastUpdatedMs === null || lastUpdatedMs > now) return null;

	if (day !== null && day !== undefined) {
		if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
		if (utcDay(lastUpdatedMs) !== day) return null;
	}

	if (raw.base_code !== "USD" || raw.source !== "exchangerate-api") return null;

	const sourceRates = raw.rates;
	if (!sourceRates || typeof sourceRates !== "object" || Array.isArray(sourceRates)) return null;
	const rates = {};
	for (const currency of WANTED) {
		const rate = sourceRates[currency];
		if (!finitePositive(rate)) return null;
		rates[currency] = rate;
	}

	// A legacy record may have captured no provider timestamp. When one is
	// present it must be a real provider UTC timestamp, no later than the fetch.
	let sourceUpdated = null;
	if (raw.source_updated !== null && raw.source_updated !== undefined) {
		if (typeof raw.source_updated !== "string") return null;
		const sourceMs = parseProviderTimestamp(raw.source_updated);
		if (sourceMs === null || sourceMs > lastUpdatedMs) return null;
		sourceUpdated = raw.source_updated;
	}

	return {
		last_updated: raw.last_updated,
		base_code: "USD",
		rates,
		source: "exchangerate-api",
		source_updated: sourceUpdated,
	};
}

/**
 * Provider observation time: the source_updated date, or the fetch date
 * when a legacy record has no provider timestamp. Null when neither is real.
 */
function observedMs(record) {
	if (!record || typeof record !== "object" || Array.isArray(record)) return null;
	return record.source_updated == null
		? parseIsoUtc(record.last_updated)
		: parseProviderTimestamp(record.source_updated);
}

export function observedDay(record) {
	const ms = observedMs(record);
	return ms === null ? null : utcDay(ms);
}

// parseRecord already enforces observation <= fetch <= now. The earlier of
// the two timestamps therefore determines when the record becomes unusable.
export function expiresAt(record) {
	return observedMs(record) + MAX_OBSERVATION_MS;
}

function compare(a, b) {
	return observedMs(a) - observedMs(b) || parseIsoUtc(a.last_updated) - parseIsoUtc(b.last_updated);
}

// A previous refresh may have written its dated copy and then lost the latest
// write. Compare both even on a healthy day. Stop once all remaining keys must
// predate the best observation. Prefer the later fetch, then latest on a tie.
export async function selectFresh(kv, now, forWrite = false) {
	async function read(key) {
		let raw;
		try {
			raw = await kv.get(key);
		} catch {
			if (forWrite) throw failure("storage unavailable");
			return null;
		}
		const day = key === "latest" ? null : key;
		const record = parseRecord(raw, now, day);
		if (!record && forWrite && parseRecord(raw, Number.MAX_SAFE_INTEGER, day)) {
			// A concurrent writer stored a record newer than our sample time.
			throw failure("newer observation");
		}
		if (!record || expiresAt(record) < now) return null;
		return { record, fromDated: day !== null };
	}

	const [latest, today] = await Promise.all([read("latest"), read(utcDay(now))]);
	let best = latest;
	if (today && (!best || compare(today.record, best.record) > 0)) best = today;
	for (let offset = DAY_MS; offset <= MAX_OBSERVATION_MS; offset += DAY_MS) {
		const day = utcDay(now - offset);
		if (best && observedDay(best.record) > day) break;
		const dated = await read(day);
		if (dated && (!best || compare(dated.record, best.record) > 0)) best = dated;
	}
	return best;
}

function failure(code) {
	return new Error(`fx-rates: ${code}`);
}

async function readSecret(env) {
	let secret;
	try {
		const store = env && env.EXCHANGE_RATE_API_KEY;
		if (!store || typeof store.get !== "function") throw new Error("missing");
		secret = await store.get();
	} catch {
		throw failure("credential unavailable");
	}
	if (typeof secret !== "string" || secret.trim() === "") throw failure("credential unavailable");
	return secret;
}

/**
 * Fetch, validate and persist today's rates. Refuse a known regression or an
 * unavailable comparison. KV is eventually consistent, so keep a single cron
 * writer and avoid overlapping it with an operator refresh.
 */
export async function refresh(env) {
	const secret = await readSecret(env);

	let response;
	try {
		response = await fetch(`${PROVIDER_HOST}/${encodeURIComponent(secret)}/latest/USD`, {
			// workerd supports manual or follow; refuse 3xx via response.ok.
			redirect: "manual",
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
	} catch {
		throw failure("provider unavailable");
	}
	if (!response) throw failure("provider unavailable");
	if (!response.ok) throw failure(`provider HTTP ${response.status}`);

	let body;
	try {
		body = await response.json();
	} catch {
		throw failure("provider rejected");
	}
	if (!body || typeof body !== "object" || Array.isArray(body) || body.result !== "success") {
		throw failure("provider rejected");
	}
	if (typeof body.time_last_update_utc !== "string") {
		throw failure("provider rejected");
	}

	const nowMs = Date.now();
	const parsed = parseRecord({
		last_updated: new Date(nowMs).toISOString(),
		base_code: body.base_code,
		rates: body.conversion_rates,
		source: "exchangerate-api",
		source_updated: body.time_last_update_utc,
	}, nowMs);
	if (!parsed) throw failure("provider rejected");
	if (expiresAt(parsed) < nowMs) throw failure("stale observation");

	const kv = env && env.FX;
	if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
		throw failure("storage unavailable");
	}

	const existing = await selectFresh(kv, nowMs, true);
	const json = JSON.stringify(parsed);
	if (existing && compare(parsed, existing.record) <= 0 && json !== JSON.stringify(existing.record)) {
		throw failure("newer observation");
	}

	// Dated copy first: a failure here leaves `latest` untouched.
	try {
		await kv.put(utcDay(nowMs), json);
		await kv.put("latest", json);
	} catch {
		throw failure("storage unavailable");
	}
	return parsed;
}
