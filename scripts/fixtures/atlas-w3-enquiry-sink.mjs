/**
 * W3 strictly local, allowlisted, marked test sink for the Atlas enquiry form.
 *
 * It follows the platform's generic form intake contract
 * (`POST /api/forms/<slug>`, JSON `{ answers, requestId, website, turnstileToken? }`)
 * on 127.0.0.1 only, in memory only. It never delivers mail, never calls another service
 * and only accepts synthetic addresses listed in TEST_ENQUIRY_EMAILS. Every request must
 * carry the explicit test marker header and a `w3-test-` request id. Used only by
 * `scripts/verify-atlas-w3-enquiry.mjs`; never part of a build or deploy.
 */
import { createServer } from "node:http";
import {
	ENQUIRY_EMAIL_MAX,
	ENQUIRY_EMAIL_PATTERN,
	ENQUIRY_MARKER,
	ENQUIRY_REQUEST_PREFIX,
} from "../../front/src/designs/atlas/lib/enquiry.ts";

export const TEST_ENQUIRY_SLUG = "atlas-brochure-test";
export const TEST_ENQUIRY_FORM = {
	slug: TEST_ENQUIRY_SLUG,
	enabled: true,
	fields: [{ key: "email", type: "email", maps_to: "email", required: true, max_length: ENQUIRY_EMAIL_MAX, label: "Email" }],
};

/** Reserved `.test` addresses only; each maps to one deterministic local test behaviour. */
export const TEST_ENQUIRY_EMAILS = {
	"brochure-test@example.test": "ok",
	"slow-ok-test@example.test": "slow-ok",
	"retry-test@example.test": "fail-once",
	"lost-response-test@example.test": "lost-response",
	"slow-once-test@example.test": "slow-once",
	"fail-test@example.test": "always-500",
	"limit-test@example.test": "ok",
	"conflict-test@example.test": "ok",
};

const MAX_BODY = 65_536;
const JSON_HEADERS = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "no-store",
	"x-robots-tag": "noindex",
};
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export async function startEnquirySink(options = {}) {
	let ipLimit = options.ipLimit ?? 10;
	const retryAfterSeconds = options.retryAfterSeconds ?? 30;
	const slowDelayMs = options.slowDelayMs ?? 90;
	let seq = 0;
	const state = {
		submissions: [],
		requests: [],
		byRequest: new Map(),
		attempts: new Map(),
		rate: new Map(),
	};

	const reset = (next = {}) => {
		if (next.ipLimit !== undefined) ipLimit = next.ipLimit;
		state.submissions.length = 0;
		state.requests.length = 0;
		state.byRequest.clear();
		state.attempts.clear();
		state.rate.clear();
	};

	const respond = (res, status, body, extraHeaders = {}) => {
		if (res.writableEnded || res.destroyed) return;
		res.writeHead(status, { ...JSON_HEADERS, ...extraHeaders });
		res.end(JSON.stringify(body));
	};
	const fail = (res, status, error, extraHeaders = {}) => respond(res, status, { error }, extraHeaders);

	let origin = "";
	let port = 0;

	const server = createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", origin);
		const log = {
			at: new Date().toISOString(),
			method: req.method ?? "",
			path: url.pathname,
			status: 0,
			outcome: "",
			marker: req.headers["x-atlas-enquiry-test"] === ENQUIRY_MARKER,
			email: null,
			requestId: null,
			bodyKeys: null,
			answerKeys: null,
		};
		const finish = (status, outcome) => {
			log.status = status;
			log.outcome = outcome;
			state.requests.push(log);
		};
		if (req.method !== "POST") {
			res.setHeader("allow", "POST");
			finish(405, "method not allowed");
			fail(res, 405, "Only POST is accepted.", { allow: "POST" });
			return;
		}
		if (url.pathname !== `/api/forms/${TEST_ENQUIRY_SLUG}`) {
			finish(404, "unknown form");
			fail(res, 404, "This form is unavailable.");
			return;
		}
		if (req.headers.host !== `127.0.0.1:${port}`) {
			finish(403, "host not allowed");
			fail(res, 403, "This test sink only accepts its loopback host.");
			return;
		}
		if (req.headers["x-atlas-enquiry-test"] !== ENQUIRY_MARKER) {
			finish(403, "test marker required");
			fail(res, 403, "This test sink only accepts marked local test requests.");
			return;
		}
		const originHeader = req.headers.origin;
		if (typeof originHeader === "string" && originHeader !== origin) {
			finish(403, "origin not allowed");
			fail(res, 403, "This test sink only accepts same-loopback origin.");
			return;
		}
		const referer = req.headers.referer;
		if (typeof referer === "string" && !referer.startsWith(`${origin}/`)) {
			finish(403, "referer not allowed");
			fail(res, 403, "This test sink only accepts same-loopback referer.");
			return;
		}
		const declared = Number(req.headers["content-length"] || 0);
		if (declared > MAX_BODY) {
			finish(413, "body too large");
			fail(res, 413, "This form submission is too large.");
			return;
		}
		const chunks = [];
		let bytes = 0;
		for await (const chunk of req) {
			bytes += chunk.length;
			if (bytes > MAX_BODY) {
				finish(413, "body too large");
				fail(res, 413, "This form submission is too large.");
				return;
			}
			chunks.push(chunk);
		}
		let input = null;
		try {
			const raw = Buffer.concat(chunks).toString("utf8");
			const parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			input = parsed;
		} catch {
			finish(400, "invalid json");
			fail(res, 400, "The form submission could not be read.");
			return;
		}
		const allowed = new Set(["answers", "requestId", "turnstileToken", "website"]);
		log.bodyKeys = Object.keys(input);
		if (Object.keys(input).some((key) => !allowed.has(key))) {
			finish(400, "unsupported body key");
			fail(res, 400, "This form request contains unsupported data.");
			return;
		}
		if (typeof input.requestId !== "string" || !input.requestId.startsWith(ENQUIRY_REQUEST_PREFIX)) {
			finish(400, "missing test requestId marker");
			fail(res, 400, "This test sink requires a marked requestId.");
			return;
		}
		log.requestId = input.requestId;
		if (typeof input.turnstileToken !== "undefined" && typeof input.turnstileToken !== "string") {
			finish(400, "invalid turnstile token");
			fail(res, 400, "Complete the security check and try again.");
			return;
		}
		if (String(input.website ?? "").trim() !== "") {
			finish(400, "honeypot rejected");
			fail(res, 400, "This form request was not accepted.");
			return;
		}
		if (!input.answers || typeof input.answers !== "object" || Array.isArray(input.answers)) {
			finish(400, "answers not object");
			fail(res, 400, "answers must be an object");
			return;
		}
		log.answerKeys = Object.keys(input.answers);
		if (Object.keys(input.answers).some((key) => key !== "email")) {
			finish(400, "unsupported answer key");
			fail(res, 400, "This form request contains unsupported data.");
			return;
		}
		const rawEmail = input.answers.email;
		if (typeof rawEmail !== "string") {
			finish(400, "email missing");
			fail(res, 400, "Email is required.");
			return;
		}
		const email = rawEmail.replace(CONTROL_CHARS, "").trim();
		log.email = email;
		if (!email) {
			finish(400, "email required");
			fail(res, 400, "Email is required.");
			return;
		}
		if (email.length > ENQUIRY_EMAIL_MAX) {
			finish(400, "email too long");
			fail(res, 400, "Email is too long.");
			return;
		}
		if (!ENQUIRY_EMAIL_PATTERN.test(email)) {
			finish(400, "email invalid");
			fail(res, 400, "Email must be a valid email address.");
			return;
		}

		// Rate limit mirrors the platform guard (per-IP window in the site's own store).
		const ip = req.socket.remoteAddress ?? "unknown";
		const count = (state.rate.get(ip) ?? 0) + 1;
		state.rate.set(ip, count);
		if (count > ipLimit) {
			finish(429, "rate limited");
			fail(res, 429, "Please wait a moment before sending another message.", {
				"retry-after": String(retryAfterSeconds),
			});
			return;
		}

		const behavior = TEST_ENQUIRY_EMAILS[email];
		if (!behavior) {
			finish(422, "email not in test allowlist");
			fail(res, 422, "This test sink only accepts allowlisted test addresses.");
			return;
		}

		const existing = state.byRequest.get(input.requestId);
		if (existing) {
			if (existing.email !== email) {
				finish(409, "duplicate requestId with different answer");
				fail(res, 409, "This request id was already used for another request.");
				return;
			}
			finish(202, "duplicate replay");
			respond(res, 202, { accepted: true, receiptId: existing.receiptId, duplicate: true });
			return;
		}

		const attempts = (state.attempts.get(email) ?? 0) + 1;
		state.attempts.set(email, attempts);
		if (behavior === "fail-once" && attempts === 1) {
			finish(503, "simulated first-attempt failure");
			fail(res, 503, "The request could not be accepted right now. Please try again.");
			return;
		}
		if (behavior === "always-500") {
			finish(500, "simulated failure");
			fail(res, 500, "This form request could not be accepted right now. Please try again.");
			return;
		}

		seq += 1;
		const receiptId = `rcpt_w3_${String(seq).padStart(4, "0")}`;
		const submission = {
			receiptId,
			form: TEST_ENQUIRY_SLUG,
			requestId: input.requestId,
			email,
			page: typeof referer === "string" ? referer.slice(origin.length) : "/",
			behavior,
			at: new Date().toISOString(),
		};
		state.submissions.push(submission);
		state.byRequest.set(input.requestId, { email, receiptId, submission });

		if (behavior === "lost-response" && attempts === 1) {
			finish(503, "stored but response lost");
			fail(res, 503, "The request could not be accepted right now. Please try again.");
			return;
		}
		if (behavior === "slow-ok" || (behavior === "slow-once" && attempts === 1)) {
			await new Promise((resolve) => setTimeout(resolve, slowDelayMs));
		}
		finish(202, "accepted");
		respond(res, 202, { accepted: true, receiptId });
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	port = address.port;
	origin = `http://127.0.0.1:${port}`;

	return {
		origin,
		port,
		slug: TEST_ENQUIRY_SLUG,
		url: `${origin}/api/forms/${TEST_ENQUIRY_SLUG}`,
		state,
		reset,
		setIpLimit(value) {
			ipLimit = value;
		},
		async close() {
			await new Promise((resolve) => server.close(() => resolve()));
		},
	};
}
