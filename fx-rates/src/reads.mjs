// Read paths for the shared `fx-rates` Worker.
//
// The wrapper owns `/refresh`, the scheduled refresh, the provider and config.
// This module answers everything else from KV (`env.FX.get()` returns the JSON
// text or null):
//
//   GET/HEAD /latest, /            -> newest fresh record (legacy shape)
//   GET/HEAD /YYYY-MM-DD           -> the exact dated record for that UTC day
//   GET/HEAD /v1/convert?from=USD&to=MXN&amount=45
//
// A latest/convert record is only served while both its fetched timestamp and
// the provider timestamp (when present) are at most 72 hours old.

import { DAY_MS, WANTED, expiresAt, observedDay, parseRecord, selectFresh, utcDay } from "./rates.mjs";

const MAX_AGE_SECONDS = 900;
const CURRENCIES = new Set(["USD", ...WANTED]);
const DATED_PATH_RE = /^\/(\d{4})-(\d{2})-(\d{2})$/;
const AMOUNT_RE = /^([0-9]+)(?:\.([0-9]+))?$/;
const MAX_INTEGER_DIGITS = 12;
const MAX_FRACTION_DIGITS = 6;

const CORS_HEADERS = {
	"access-control-allow-origin": "*",
	"access-control-allow-methods": "GET, HEAD, OPTIONS",
	"access-control-allow-headers": "*",
};

function response(method, status, body, headers = {}) {
	return new Response(method === "HEAD" ? null : body, {
		status,
		headers: { ...CORS_HEADERS, ...headers },
	});
}

function errorResponse(method, status, code) {
	return response(method, status, JSON.stringify({ error: code }), {
		"content-type": "application/json",
		"cache-control": "no-store",
	});
}

function successResponse(method, body, cacheControl) {
	return response(method, 200, JSON.stringify(body), {
		"content-type": "application/json",
		"cache-control": cacheControl,
	});
}

function preflight() {
	return new Response(null, {
		status: 204,
		headers: { ...CORS_HEADERS, "access-control-max-age": "86400" },
	});
}

function methodNotAllowed(method) {
	return response(
		method,
		405,
		JSON.stringify({ error: "method_not_allowed" }),
		{
			allow: "GET, HEAD, OPTIONS",
			"content-type": "application/json",
			"cache-control": "no-store",
		},
	);
}

// Strict real UTC day for the dated route: exact 4-2-2 fields, year 1000..9999,
// no calendar rollover (2026-02-30 and 2025-02-29 are invalid).
function requestedDay(match) {
	const year = Number(match[1]);
	const month = Number(match[2]);
	const date = Number(match[3]);
	if (year < 1000 || year > 9999) return null;
	const epoch = Date.UTC(year, month - 1, date);
	const check = new Date(epoch);
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== date
	) {
		return null;
	}
	return `${match[1]}-${match[2]}-${match[3]}`;
}

function parseAmount(text) {
	const match = AMOUNT_RE.exec(text);
	if (match === null) return null;
	if (match[1].length > MAX_INTEGER_DIGITS) return null;
	if (match[2] !== undefined && match[2].length > MAX_FRACTION_DIGITS) {
		return null;
	}
	const value = Number(text);
	return Number.isFinite(value) ? value : null;
}

// Cache for at most max-age=900, never past the next UTC midnight, and for
// latest/convert never past the moment a timestamp leaves the 72-hour window.
function cacheControl(record, now, latestLike) {
	const nextMidnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
	const until = latestLike ? Math.min(nextMidnight, expiresAt(record)) : nextMidnight;
	const ttl = Math.min(MAX_AGE_SECONDS, Math.max(0, Math.floor((until - now) / 1000)));
	return `public, max-age=${ttl}`;
}

async function datedRoute(method, match, env, clock) {
	const day = requestedDay(match);
	if (day === null) return errorResponse(method, 400, "invalid_date");

	let raw;
	try {
		raw = await env.FX.get(day);
	} catch {
		return errorResponse(method, 503, "rates_unavailable");
	}
	if (raw === null || raw === undefined) {
		return errorResponse(method, 404, "not_found");
	}

	const now = clock();
	const record = parseRecord(raw, now, day);
	if (record === null) return errorResponse(method, 503, "rates_unavailable");
	return successResponse(method, record, cacheControl(record, now, false));
}

function conversionQuery(method, url) {
	const params = url.searchParams;
	const allowed = new Set(["from", "to", "amount"]);
	const seen = new Set();
	for (const [key] of params) {
		if (!allowed.has(key) || seen.has(key)) {
			return errorResponse(method, 400, "invalid_query");
		}
		seen.add(key);
	}

	const from = params.get("from");
	const to = params.get("to");
	if (
		from === null ||
		to === null ||
		!CURRENCIES.has(from) ||
		!CURRENCIES.has(to)
	) {
		return errorResponse(method, 400, "invalid_currency");
	}

	const amountParam = params.get("amount");
	let amount = 1;
	if (amountParam !== null) {
		const parsed = parseAmount(amountParam);
		if (parsed === null) return errorResponse(method, 400, "invalid_amount");
		amount = parsed;
	}

	return { from, to, amount };
}

async function currentRoute(method, url, env, clock) {
	const query = url ? conversionQuery(method, url) : null;
	if (query instanceof Response) return query;
	const selected = await selectFresh(env.FX, clock());
	const now = clock();
	if (!selected || expiresAt(selected.record) < now) return errorResponse(method, 503, "rates_unavailable");
	const record = selected.record;
	const cache = cacheControl(record, now, true);
	if (!query) return successResponse(method, record, cache);
	const { from, to, amount } = query;

	// USD is the stored base (1 USD = rates[X] X).
	const unitsPerUsd = {
		USD: 1,
		MXN: record.rates.MXN,
		CAD: record.rates.CAD,
		EUR: record.rates.EUR,
	};
	const rate = unitsPerUsd[to] / unitsPerUsd[from];
	const converted = amount * rate;
	if (
		!Number.isFinite(rate) ||
		!(rate > 0) ||
		!Number.isFinite(converted) ||
		(amount !== 0 && converted === 0)
	) {
		return errorResponse(method, 503, "rates_unavailable");
	}

	const asOf = observedDay(record);
	if (asOf === null) return errorResponse(method, 503, "rates_unavailable");
	const today = utcDay(now);
	const fallback =
		selected.fromDated ||
		record.source_updated === null ||
		record.source_updated === undefined ||
		asOf < today;

	return successResponse(
		method,
		{
			from,
			to,
			amount,
			rate,
			converted,
			asOf,
			fetchedAt: record.last_updated,
			source: record.source,
			sourceUpdated: record.source_updated,
			fallback,
		},
		cache,
	);
}

/**
 * Read-only HTTP surface for the shared fx-rates Worker.
 *
 * @param {Request} request incoming GET/HEAD/OPTIONS request
 * @param {{FX: {get(key: string): Promise<string|null>}}} env Worker bindings
 * @param {number} now Unix epoch milliseconds
 * @returns {Promise<Response>}
 */
export async function readRates(request, env, now) {
	const method = request.method.toUpperCase();
	let url;
	try {
		url = new URL(request.url);
	} catch {
		return errorResponse(method, 404, "not_found");
	}

	const path = url.pathname.replace(/\/+$/, "");
	const isLatest = path === "" || path === "/latest";
	const isConvert = path === "/v1/convert";
	const dateMatch = DATED_PATH_RE.exec(path);
	const isDated = dateMatch !== null;

	if (!isLatest && !isConvert && !isDated) {
		return errorResponse(method, 404, "not_found");
	}
	if (method === "OPTIONS") return preflight();
	if (method !== "GET" && method !== "HEAD") return methodNotAllowed(method);

	const clock = Number.isFinite(now) ? () => now : Date.now;
	try {
		if (isDated) return await datedRoute(method, dateMatch, env, clock);
		return await currentRoute(method, isConvert ? url : null, env, clock);
	} catch {
		// Fixed code only; never surface KV keys, fetch details or stack text.
		return errorResponse(method, 503, "rates_unavailable");
	}
}
