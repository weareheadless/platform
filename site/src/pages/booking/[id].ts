/**
 * The generic booking-request surface: `GET/POST /booking/<id>`.
 *
 * Legacy sites link to a booking type page on this path. The platform has no calendar
 * with bookable slots, so the generic equivalent is a request form: a visitor asks for an
 * appointment, the request is stored in the site's `submissions` collection (form `booking`) and
 * the hub notifies the owner, who confirms by reply. The booking id is kept with the request so
 * the owner knows which service it names.
 *
 * A plain form post works without JavaScript; the success state is `?booked=1` on the same URL.
 */
import type { APIRoute } from "astro";
import { getSiteSettings } from "emdash";

import {
	clean,
	fail,
	fingerprintPayload,
	HONEYPOT,
	isEmail,
	json,
	notifyHub,
	rateLimited,
	runtimeDb,
	sameOrigin,
	storeSubmission,
	submitOnce,
} from "../../lib/form-delivery";

export const prerender = false;

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const COPY = {
	es: {
		title: "Reservar cita",
		lead: "Envíame tus datos y te contactaré para confirmar la disponibilidad.",
		name: "Tu nombre",
		email: "Correo electrónico",
		date: "Fecha preferida",
		time: "Hora preferida",
		notes: "¿Algo que deba saber?",
		consent: "Acepto que el negocio use estos datos para gestionar mi cita.",
		submit: "Enviar solicitud",
		success: "Gracias. Tu solicitud de cita fue recibida; te contactaré para confirmar.",
		error: "No se pudo enviar tu solicitud. Inténtalo de nuevo.",
		back: "Volver al sitio",
	},
	en: {
		title: "Book an appointment",
		lead: "Send me your details and I will contact you to confirm availability.",
		name: "Your name",
		email: "Email address",
		date: "Preferred date",
		time: "Preferred time",
		notes: "Anything I should know?",
		consent: "I agree that the business may use these details to manage my appointment.",
		submit: "Send request",
		success: "Thank you. Your appointment request was received; I will contact you to confirm.",
		error: "Your request could not be sent. Please try again.",
		back: "Back to the site",
	},
} as const;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function localeOf(request: Request): "es" | "en" {
	const url = new URL(request.url);
	return url.searchParams.get("locale")?.toLowerCase() === "es" ? "es" : "en";
}

async function siteTitle(): Promise<string> {
	try {
		const settings = (await getSiteSettings()) as { title?: string } | null;
		return clean(settings?.title ?? "", 120);
	} catch {
		return "";
	}
}

function pageHtml(id: string, locale: "es" | "en", title: string, state: "form" | "sent" | "error", requestId = ""): string {
	const copy = COPY[locale];
	const fullTitle = title ? `${copy.title} — ${title}` : copy.title;
	const body =
		state === "sent"
			? `<p class="notice" role="status">${escapeHtml(copy.success)}</p><p><a href="/">${escapeHtml(copy.back)}</a></p>`
			: `${state === "error" ? `<p class="error" role="alert">${escapeHtml(copy.error)}</p>` : ""}
<form method="post" action="/booking/${encodeURIComponent(id)}?locale=${locale}">
  <input type="hidden" name="locale" value="${locale}" />
  ${requestId ? `<input type="hidden" name="requestId" value="${escapeHtml(requestId)}" />` : ""}
  <label><span>${escapeHtml(copy.name)}</span><input name="name" autocomplete="name" maxlength="120" required /></label>
  <label><span>${escapeHtml(copy.email)}</span><input type="email" name="email" autocomplete="email" maxlength="254" required /></label>
  <div class="row">
    <label><span>${escapeHtml(copy.date)}</span><input type="date" name="date" required /></label>
    <label><span>${escapeHtml(copy.time)}</span><input type="time" name="time" /></label>
  </div>
  <label><span>${escapeHtml(copy.notes)}</span><textarea name="notes" rows="3" maxlength="2000"></textarea></label>
  <label class="check"><input type="checkbox" name="consent" value="on" required /><span>${escapeHtml(copy.consent)}</span></label>
  <div class="honeypot" aria-hidden="true"><label>Website<input name="${HONEYPOT}" tabindex="-1" autocomplete="off" /></label></div>
  <button type="submit">${escapeHtml(copy.submit)}</button>
</form>`;
	return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(fullTitle)}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.5;background:#faf8f5;color:#1c1917}
main{max-width:36rem;margin:0 auto;padding:2rem 1.25rem 3rem}
h1{font-size:1.7rem;line-height:1.2;margin:0 0 .5rem}
p.lead{opacity:.75;margin:0 0 1.5rem}
form{display:grid;gap:.9rem}
label{display:grid;gap:.3rem}
label span{font-size:.85rem;font-weight:600}
input,textarea{font:inherit;padding:.65rem .75rem;border:1px solid #d6d3d1;border-radius:8px;background:transparent;color:inherit;width:100%;box-sizing:border-box}
.row{display:grid;grid-template-columns:1fr 1fr;gap:.9rem}
.check{grid-template-columns:auto 1fr;align-items:start;gap:.6rem}
.check input{width:auto;margin-top:.25rem}
button{justify-self:start;font:inherit;font-weight:600;padding:.7rem 1.4rem;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer}
.notice{padding:1rem;border-radius:10px;background:#e7f5ec}
.error{padding:1rem;border-radius:10px;background:#fde8e8}
.honeypot{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
a{color:inherit}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}input,textarea{border-color:#444}.notice{background:#143322}.error{background:#3a1515}}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(copy.title)}</h1>
${state === "form" ? `<p class="lead">${escapeHtml(copy.lead)}</p>` : ""}
${body}
</main>
</body>
</html>`;
}

export const GET: APIRoute = async ({ params, request }) => {
	const id = String(params.id ?? "");
	if (!ID_RE.test(id)) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
	const url = new URL(request.url);
	const locale = localeOf(request);
	const state = url.searchParams.get("booked") === "1" ? "sent" : url.searchParams.get("error") === "1" ? "error" : "form";
	const requestId = state === "form" && typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "";
	return new Response(pageHtml(id, locale, await siteTitle(), state, requestId), {
		status: 200,
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
	});
};

export const POST: APIRoute = async ({ params, request, locals }) => {
	const id = String(params.id ?? "");
	if (!ID_RE.test(id)) return fail("This booking page is unavailable.", 404);
	if (!sameOrigin(request)) return fail("This request was not accepted.", 403);
	const locale = localeOf(request);
	let form = false;
	let input: Record<string, unknown>;
	if ((request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
		form = true;
		const data = await request.formData();
		input = {};
		for (const [key, value] of data.entries()) if (typeof value === "string") input[key] = value;
	} else {
		try {
			const parsed = await request.json();
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			input = parsed as Record<string, unknown>;
		} catch {
			return fail("The request could not be read.", 400);
		}
	}
	const redirect = (query: string) =>
		new Response(null, {
			status: 303,
			headers: { location: `/booking/${encodeURIComponent(id)}?locale=${locale}&${query}`, "cache-control": "no-store", "x-robots-tag": "noindex" },
		});
	const refuse = (error: string, status = 400) => (form ? redirect("error=1") : fail(error, status));
	if (String(input[HONEYPOT] ?? "").trim() !== "") return refuse("This request was not accepted.", 400);
	if (typeof input.requestId !== "undefined" && (typeof input.requestId !== "string" || input.requestId.length > 100)) {
		return refuse("This request could not be verified. Please try again.", 400);
	}
	const requestId = typeof input.requestId === "string" && input.requestId.length > 0 ? input.requestId : null;
	const name = clean(input.name, 120);
	const email = clean(input.email, 254);
	const date = clean(input.date, 40);
	const time = clean(input.time, 40);
	const notes = clean(input.notes, 2000);
	const consent = input.consent === true || ["on", "true", "1", "yes"].includes(String(input.consent ?? "").toLowerCase());
	if (!name) return refuse("Your name is required.", 400);
	if (!isEmail(email)) return refuse("A valid email address is required.", 400);
	if (!date) return refuse("A preferred date is required.", 400);
	if (!consent) return refuse("Please accept the appointment terms.", 400);
	if (await rateLimited(request, "booking")) return refuse("Please wait a moment before sending another request.", 429);
	const db = runtimeDb(locals);
	if (!db) return refuse("This website is not ready to receive requests.", 503);

	const lines = [`Preferred date: ${date}`, `Preferred time: ${time || "—"}`, "", "Notes:", notes || "—"];
	const page = `/booking/${id}`;
	const submission = {
		form: "booking",
		page,
		name,
		email,
		message: lines.join("\n"),
		fields: { booking_id: id, preferred_date: date, ...(time ? { preferred_time: time } : {}) },
	};
	let entryId: string;
	let replayed = false;
	try {
		if (requestId) {
			const fingerprint = await fingerprintPayload({ booking_id: id, name, email, date, time, notes });
			const result = await submitOnce(db as never, {
				scope: `booking:${id}`,
				requestId,
				fingerprint,
				store: () => storeSubmission(db, { ...submission, requestId }),
			});
			if (!result.ok) return refuse("This request was already sent with different details.", 409);
			entryId = result.id;
			replayed = result.replayed;
		} else {
			entryId = await storeSubmission(db, submission);
		}
	} catch (error) {
		console.error("[booking] store failed", error);
		return refuse("The request could not be stored.", 500);
	}
	if (!replayed) notifyHub(entryId);
	if (form) return redirect("booked=1");
	return json({ accepted: true, booked: true, receiptId: entryId }, 202);
};
