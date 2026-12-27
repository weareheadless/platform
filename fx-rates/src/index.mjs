import { refresh } from "./rates.mjs";
import { readRates } from "./reads.mjs";

// No CORS or caching on the operator endpoint, including errors.
function operatorResponse(method, status, body) {
	return new Response(method === "HEAD" ? null : JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store" },
	});
}

async function authorized(request, env) {
	const supplied = request.headers.get("authorization");
	if (request.method !== "POST" || !supplied?.startsWith("Bearer ")) return false;
	try {
		const token = await env.REFRESH_TOKEN.get();
		if (typeof token !== "string" || !token.trim()) return false;
		const encoder = new TextEncoder();
		const expected = encoder.encode(`Bearer ${token}`);
		const actual = encoder.encode(supplied);
		return expected.length === actual.length && crypto.subtle.timingSafeEqual(expected, actual);
	} catch {
		return false;
	}
}

export default {
	async fetch(request, env) {
		const path = new URL(request.url).pathname.replace(/\/+$/, "");
		if (path !== "/refresh") return readRates(request, env);
		if (!(await authorized(request, env))) {
			return operatorResponse(request.method, 403, { error: "forbidden" });
		}
		try {
			return operatorResponse(request.method, 200, await refresh(env));
		} catch {
			return operatorResponse(request.method, 503, { error: "rates_unavailable" });
		}
	},

	async scheduled(_controller, env) {
		// Reject the event on failure so Cron records it. refresh only throws
		// sanitized errors; no request URL or provider message is logged.
		await refresh(env);
	},
};
