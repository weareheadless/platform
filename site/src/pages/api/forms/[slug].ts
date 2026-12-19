/**
 * The generic contact-form intake: `POST /api/forms/<slug>`.
 *
 * A site's form page posts JSON `{ answers, requestId, turnstileToken, website }` where the
 * answers are keyed by the field id in that site's `contact_forms` definition. This endpoint
 * serves the same contract on the platform for every site: it finds the site's published
 * `contact_forms` entry by slug, validates its required fields and lengths, stores the message
 * in the site's own `submissions` collection, and tells the hub to deliver it to the owner.
 * The earlier published form path answers 308 to this one in compose until 2027-01-01, so
 * pages cached before the rename keep working.
 *
 * Turnstile is enforced by the form page when the site has a widget; the platform has no
 * Turnstile secret, so the token is accepted and not verified here. The honeypot and rate limit
 * still apply.
 */
import type { APIRoute } from "astro";
import { ContentRepository } from "emdash";

import {
	fail,
	fingerprintPayload,
	HONEYPOT,
	notifyHub,
	parseFormFields,
	rateLimited,
	runtimeDb,
	sameOrigin,
	sourcePage,
	storeSubmission,
	submitOnce,
	validateAnswers,
} from "../../../lib/form-delivery";

export const prerender = false;

/** Only a POST submits a form; answer like the legacy route did for any other method. */
export const GET: APIRoute = async () =>
	new Response(null, { status: 405, headers: { allow: "POST", "cache-control": "no-store", "x-robots-tag": "noindex" } });

const MAX_BODY = 65_536;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function entryData(entry: unknown): Record<string, unknown> {
	const item = entry as { data?: Record<string, unknown> } | null;
	return item?.data && typeof item.data === "object" ? item.data : {};
}

export const POST: APIRoute = async ({ request, params, locals }) => {
	if (!sameOrigin(request)) return fail("This form request was not accepted.", 403);
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MAX_BODY) return fail("This form submission is too large.", 413);
	const raw = await request.text();
	if (new TextEncoder().encode(raw).byteLength > MAX_BODY) return fail("This form submission is too large.", 413);
	let input: Record<string, unknown>;
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
		input = parsed as Record<string, unknown>;
	} catch {
		return fail("The form submission could not be read.", 400);
	}
	const allowed = new Set(["answers", "requestId", "turnstileToken", "website"]);
	if (Object.keys(input).some((key) => !allowed.has(key))) return fail("This form request contains unsupported data.", 400);
	if (typeof input.requestId !== "undefined" && (typeof input.requestId !== "string" || input.requestId.length > 100)) {
		return fail("The form request could not be verified. Please try again.", 400);
	}
	const requestId = typeof input.requestId === "string" && input.requestId.length > 0 ? input.requestId : null;
	if (typeof input.turnstileToken !== "undefined" && typeof input.turnstileToken !== "string") {
		return fail("Complete the security check and try again.", 400);
	}
	const slug = String(params.slug ?? "");
	if (!SLUG_RE.test(slug) || slug.length > 80) return fail("This form is unavailable.", 404);
	if (String(input[HONEYPOT] ?? "").trim() !== "") return fail("This form request was not accepted.", 400);
	if (await rateLimited(request, `form:${slug}`)) return fail("Please wait a moment before sending another message.", 429);

	const db = runtimeDb(locals);
	if (!db) return fail("This website is not ready to receive form messages.", 503);

	let entry: unknown = null;
	try {
		const repo = new ContentRepository(db as never);
		entry = await repo.findByIdOrSlug("contact_forms", slug);
	} catch (error) {
		console.error("[forms] definition read failed", error);
		return fail("This form is temporarily unavailable. Please try again later.", 503);
	}
	const item = entry as { status?: string; data?: Record<string, unknown> } | null;
	const data = entryData(entry);
	if (!item || (item.status && item.status !== "published")) return fail("This form is not accepting messages.", 404);
	const enabled = data.enabled;
	if (enabled === 0 || enabled === false || enabled === "0" || enabled === "false") return fail("This form is not accepting messages.", 404);

	const definitions = parseFormFields(data.fields);
	if (!definitions.length) return fail("This form is not accepting messages.", 404);
	const checked = validateAnswers(definitions, input.answers);
	if (!checked.ok) return fail(checked.error, 400);

	const page = sourcePage(request);
	const submission = {
		form: slug,
		page,
		name: checked.name,
		email: checked.email,
		message: checked.message,
		fields: checked.fields,
	};
	let id: string;
	let replayed = false;
	try {
		if (requestId) {
			const fingerprint = await fingerprintPayload({
				form: slug,
				name: checked.name,
				email: checked.email,
				message: checked.message,
				fields: checked.fields,
			});
			const result = await submitOnce(db as never, {
				scope: `form:${slug}`,
				requestId,
				fingerprint,
				store: () => storeSubmission(db, { ...submission, requestId }),
			});
			if (!result.ok) return fail("This form request was already sent with different details.", 409);
			id = result.id;
			replayed = result.replayed;
		} else {
			id = await storeSubmission(db, submission);
		}
	} catch (error) {
		console.error("[forms] store failed", error);
		return fail("This form request could not be accepted right now. Please try again.", 500);
	}
	if (!replayed) notifyHub(id);
	return new Response(JSON.stringify({ accepted: true, receiptId: id }), {
		status: 202,
		headers: { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" },
	});
};
