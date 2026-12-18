/**
 * Atlas W3 controlled enquiry: one email field, sent only to the platform's generic form
 * contract (`POST /api/forms/<slug>` with `{ answers, requestId, turnstileToken?, website }`).
 *
 * The brochure form is no-send by default: nothing is requested unless the page explicitly
 * renders the component in `test` mode, and test mode only accepts an allowlisted loopback
 * sink (`http://127.0.0.1:<port>/api/forms/<slug>`, or a same-path request on a loopback
 * page). There is no production/live mode here; connecting a real destination is separate
 * approval. The test marker travels in `x-atlas-enquiry-test` and the `w3-test-` request id
 * prefix, never as an extra body field, because the platform rejects unknown body keys.
 *
 * This module is dependency-free and safe in Astro SSR, the browser controller, and Node
 * tests (no DOM or framework globals required at import time).
 */

export type EnquiryLocale = "en" | "es";
export type EnquiryMode = "no-send" | "test";

export const ENQUIRY_MARKER = "atlas-w3-enquiry-test";
export const ENQUIRY_REQUEST_PREFIX = "w3-test-";
export const ENQUIRY_EMAIL_MAX = 254;
export const ENQUIRY_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const FORM_PATH = /^\/api\/forms\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const LOOPBACK_FORM_URL = /^http:\/\/(127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(\/api\/forms\/[a-z0-9]+(?:-[a-z0-9]+)*)$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export type EnquiryCopy = ReturnType<typeof enquiryCopy>;

/** Every visible string in both site locales; no copy is fetched or translated at runtime. */
export function enquiryCopy(locale: EnquiryLocale) {
	const es = locale === "es";
	const t = (en: string, spanish: string) => (es ? spanish : en);
	return {
		title: t("Request the brochure", "Solicitar el folleto"),
		noteNoSend: t(
			"Email delivery is not connected yet. Nothing is sent.",
			"El envío por correo aún no está conectado. No se envía nada.",
		),
		testNote: t(
			"Test mode · local test sink only. No real request is sent.",
			"Modo de prueba · solo receptor local de prueba. No se envía ninguna solicitud real.",
		),
		testSuccess: t(
			"Test request accepted by the local sink. Nothing was sent to a real recipient.",
			"Solicitud de prueba aceptada por el receptor local. No se envió nada a un destinatario real.",
		),
		configError: t(
			"This test form is not configured. Nothing is sent.",
			"Este formulario de prueba no está configurado. No se envía nada.",
		),
		jsRequired: t(
			"JavaScript is required to send this form.",
			"Se requiere JavaScript para enviar este formulario.",
		),
		emailLabel: t("Email", "Correo"),
		placeholder: t("you@example.com", "tu@ejemplo.com"),
		send: t("Request", "Solicitar"),
		sending: t("Sending…", "Enviando…"),
		required: t("Enter an email address.", "Escribe un correo electrónico."),
		invalid: t("Enter a valid email address.", "Escribe un correo electrónico válido."),
		tooLong: t("That email address is too long.", "Ese correo electrónico es demasiado largo."),
		rejected: t(
			"The request was not accepted. Check the email address and try again.",
			"No se aceptó la solicitud. Revisa el correo e inténtalo de nuevo.",
		),
		unavailable: t(
			"This form is not available right now. Please try again later.",
			"Este formulario no está disponible ahora. Inténtalo más tarde.",
		),
		duplicate: t(
			"This request was already received or is still being processed. Please wait before sending again.",
			"Esta solicitud ya se recibió o aún se está procesando. Espera antes de enviar de nuevo.",
		),
		rateLimited: (seconds: number | null) =>
			es
				? seconds
					? `Demasiados intentos. Espera ${seconds} segundos antes de intentarlo de nuevo.`
					: "Demasiados intentos. Espera un momento antes de intentarlo de nuevo."
				: seconds
					? `Too many attempts. Please wait ${seconds} seconds before trying again.`
					: "Too many attempts. Please wait a moment before trying again.",
		retry: t(
			"The request could not be sent right now. Please try again.",
			"No se pudo enviar la solicitud ahora. Inténtalo de nuevo.",
		),
		honeypot: t("Company", "Empresa"),
	};
}

export type EmailValidation =
	| { ok: true; value: string }
	| { ok: false; code: "required" | "invalid" | "too-long" };

/** Mirrors platform `form-delivery.ts`: strip control characters, trim, max 254, basic email. */
export function validateEnquiryEmail(raw: unknown): EmailValidation {
	const value = typeof raw === "string" ? raw.replace(CONTROL_CHARS, "").trim() : "";
	if (!value) return { ok: false, code: "required" };
	if (value.length > ENQUIRY_EMAIL_MAX) return { ok: false, code: "too-long" };
	if (!ENQUIRY_EMAIL_PATTERN.test(value)) return { ok: false, code: "invalid" };
	return { ok: true, value };
}

export type EndpointCheck =
	| { ok: true; endpoint: string; slug: string }
	| { ok: false; reason: "mode" | "shape" | "not-loopback" };

/**
 * A test endpoint must be `/api/forms/<slug>` itself or an explicit loopback URL. Relative
 * paths are only accepted on a loopback page; an external host, userinfo, query, fragment,
 * encoded path or non-loopback hostname fails closed.
 */
export function allowedEnquiryEndpoint(
	raw: unknown,
	mode: EnquiryMode,
	opts: { pageHostname?: string | null } = {},
): EndpointCheck {
	if (mode !== "test") return { ok: false, reason: "mode" };
	if (typeof raw !== "string") return { ok: false, reason: "shape" };
	const endpoint = raw.trim();
	if (!endpoint || endpoint.length > 2048 || CONTROL_CHARS.test(endpoint)) return { ok: false, reason: "shape" };
	const relative = FORM_PATH.exec(endpoint);
	if (relative) {
		const hostname = String(opts.pageHostname ?? "").replace(/^\[|\]$/g, "");
		if (hostname === "127.0.0.1" || hostname === "::1") {
			return { ok: true, endpoint, slug: relative[1]! };
		}
		return { ok: false, reason: "not-loopback" };
	}
	const absolute = LOOPBACK_FORM_URL.exec(endpoint);
	if (absolute) {
		if (absolute[2] !== undefined) {
			const port = Number(absolute[2]);
			if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: "shape" };
		}
		return { ok: true, endpoint, slug: absolute[3]!.split("/").pop()! };
	}
	return { ok: false, reason: "shape" };
}

/** Stable test marker in the request id; random id stays within the platform's 100-char max. */
export function createEnquiryRequestId(random?: string): string {
	let id = random;
	if (!id) {
		const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
		if (crypto && typeof crypto.randomUUID === "function") id = crypto.randomUUID();
		else id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
	}
	const clean = String(id).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80) || "request";
	return `${ENQUIRY_REQUEST_PREFIX}${clean}`;
}

export type EnquiryPayload = {
	answers: { email: string };
	requestId: string;
	website: string;
};

/**
 * The exact body allowed by platform `/api/forms/<slug>`: only `answers`, `requestId`,
 * `turnstileToken` and `website`; this form has one field and no Turnstile widget, so the
 * email answer is the only answer key and no token is invented.
 */
export function buildEnquiryPayload(email: string, requestId: string, honeypot = ""): EnquiryPayload {
	if (!REQUEST_ID_PATTERN.test(requestId)) throw new Error("invalid requestId");
	return {
		answers: { email: email.replace(CONTROL_CHARS, "").trim() },
		requestId,
		website: String(honeypot ?? "").replace(CONTROL_CHARS, "").slice(0, 500),
	};
}

export type EnquiryFetchResponse = {
	status: number;
	headers?: { get?: (name: string) => string | null };
	text(): Promise<string>;
};
export type EnquiryFetch = (
	input: string,
	init: { method: string; headers: Record<string, string>; body: string; signal?: unknown },
) => Promise<EnquiryFetchResponse>;

export type EnquiryOutcome =
	| { ok: true; status: 202; receiptId: string; duplicate: boolean }
	| {
			ok: false;
			code: "validation" | "config" | "rejected" | "unavailable" | "duplicate" | "rate-limited" | "retry";
			message: string;
			status?: number;
			validation?: "required" | "invalid" | "too-long";
			retryAfter?: number | null;
			timedOut?: boolean;
	  };

function retryAfterSeconds(headers: EnquiryFetchResponse["headers"]): number | null {
	const raw = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
	if (typeof raw !== "string" || !raw.trim()) return null;
	const seconds = Number(raw.trim());
	return Number.isInteger(seconds) && seconds >= 0 ? seconds : null;
}

export type SendEnquiryOptions = {
	email: string;
	requestId: string;
	endpoint: string;
	mode: EnquiryMode;
	locale: EnquiryLocale;
	honeypot?: string;
	marker?: string;
	timeoutMs?: number;
	fetchImpl?: EnquiryFetch;
	pageHostname?: string | null;
};

/** One bounded submission attempt. Callers keep the same requestId when retrying. */
export async function sendEnquiry(options: SendEnquiryOptions): Promise<EnquiryOutcome> {
	const copy = enquiryCopy(options.locale);
	const validation = validateEnquiryEmail(options.email);
	if (!validation.ok) {
		const message =
			validation.code === "required" ? copy.required : validation.code === "too-long" ? copy.tooLong : copy.invalid;
		return { ok: false, code: "validation", validation: validation.code, message };
	}
	const endpoint = allowedEnquiryEndpoint(options.endpoint, options.mode, { pageHostname: options.pageHostname });
	if (!endpoint.ok) return { ok: false, code: "config", message: copy.configError };
	if (!REQUEST_ID_PATTERN.test(options.requestId)) return { ok: false, code: "config", message: copy.configError };
	const slug = endpoint.slug;
	if (!FORM_PATH.test(`/api/forms/${slug}`)) return { ok: false, code: "config", message: copy.configError };
	const fetchImpl = options.fetchImpl ?? ((globalThis as { fetch?: EnquiryFetch }).fetch as EnquiryFetch | undefined);
	if (!fetchImpl) return { ok: false, code: "retry", message: copy.retry };

	let payload: EnquiryPayload;
	try {
		payload = buildEnquiryPayload(validation.value, options.requestId, options.honeypot ?? "");
	} catch {
		return { ok: false, code: "config", message: copy.configError };
	}
	const headers: Record<string, string> = { "content-type": "application/json" };
	if (options.mode === "test") headers["x-atlas-enquiry-test"] = options.marker ?? ENQUIRY_MARKER;

	const timeoutMs = Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : 12000;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let timedOut = false;
	let controller: { signal: unknown; abort(): void } | null = null;
	const AbortCtor = (globalThis as { AbortController?: new () => { signal: unknown; abort(): void } }).AbortController;
	if (AbortCtor && timeoutMs > 0) {
		controller = new AbortCtor();
		timer = setTimeout(() => {
			timedOut = true;
			try {
				controller?.abort();
			} catch {
				/* already settled */
			}
		}, timeoutMs);
	}
	try {
		const requestInit: { method: string; headers: Record<string, string>; body: string; signal?: unknown } = {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
		};
		if (controller) requestInit.signal = controller.signal;
		const response = await fetchImpl(endpoint.endpoint, requestInit);
		let body: Record<string, unknown> | null = null;
		try {
			const text = await response.text();
			if (text) body = JSON.parse(text) as Record<string, unknown>;
		} catch {
			body = null;
		}
		const status = Number(response.status);
		if (status === 202) {
			if (
				body &&
				body.accepted === true &&
				typeof body.receiptId === "string" &&
				body.receiptId.length > 0
			) {
				return {
					ok: true,
					status: 202,
					receiptId: body.receiptId,
					duplicate: body.duplicate === true,
				};
			}
			return { ok: false, code: "retry", status, message: copy.retry };
		}
		if (status === 429) {
			const seconds = retryAfterSeconds(response.headers);
			return { ok: false, code: "rate-limited", status, retryAfter: seconds, message: copy.rateLimited(seconds) };
		}
		if (status === 409) return { ok: false, code: "duplicate", status, message: copy.duplicate };
		if (status === 404) return { ok: false, code: "unavailable", status, message: copy.unavailable };
		if (status === 400 || status === 403 || status === 413 || status === 422) {
			return { ok: false, code: "rejected", status, message: copy.rejected };
		}
		if (status >= 500 && status <= 599) return { ok: false, code: "retry", status, message: copy.retry };
		return { ok: false, code: "retry", status, message: copy.retry };
	} catch {
		return { ok: false, code: "retry", message: copy.retry, timedOut };
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export interface EnquiryFormLike {
	addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void;
	removeEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
}
export interface EnquiryInputLike {
	value: string;
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
	focus(): void;
}
export interface EnquiryButtonLike {
	disabled: boolean;
	textContent: string | null;
	setAttribute(name: string, value: string): void;
}
export interface EnquiryStatusLike {
	textContent: string | null;
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
}
export interface EnquiryElements {
	form: EnquiryFormLike;
	input: EnquiryInputLike;
	button: EnquiryButtonLike;
	status: EnquiryStatusLike;
	honeypot?: { value: string } | null;
}

export type EnquiryStateEvent = {
	state: string;
	code?: string;
	validation?: string;
	status?: number;
	receiptId?: string;
	duplicate?: boolean;
	retryAfter?: number | null;
	requestId?: string;
};

export type WireEnquiryOptions = {
	locale?: EnquiryLocale;
	mode?: EnquiryMode;
	endpoint?: string | null;
	marker?: string;
	timeoutMs?: number;
	fetchImpl?: EnquiryFetch;
	idFactory?: () => string;
	pageHostname?: string | null;
	onState?: (event: EnquiryStateEvent) => void;
};

export type EnquiryController = {
	submit(): Promise<void>;
	destroy(): void;
	state(): string;
	pendingRequestId(): string | null;
};

/**
 * Wires one rendered enquiry form. No-send is a hard branch: it never calls fetch, even if a
 * caller supplies an endpoint. Test mode validates the endpoint again at runtime and fails
 * closed on any non-loopback page/host. One in-flight submission at most; retries reuse the
 * same requestId until the visitor edits the email.
 */
export function wireEnquiryForm(elements: EnquiryElements, options: WireEnquiryOptions = {}): EnquiryController {
	const locale: EnquiryLocale = options.locale === "es" ? "es" : "en";
	const copy = enquiryCopy(locale);
	const mode: EnquiryMode = options.mode === "test" ? "test" : "no-send";
	const initialLabel = (elements.button.textContent ?? copy.send).trim() || copy.send;
	const baseDescribedBy = elements.input.getAttribute("aria-describedby") ?? "";
	const statusId = elements.status.getAttribute("id") ?? "";
	const pageHostname =
		options.pageHostname ?? ((globalThis as { location?: { hostname?: string } }).location?.hostname ?? null);
	const endpointCheck =
		mode === "test"
			? allowedEnquiryEndpoint(options.endpoint ?? null, mode, { pageHostname })
			: ({ ok: false, reason: "mode" } as const);
	const onState = options.onState ?? (() => {});
	let busy = false;
	let stateName = "idle";
	let pending: { requestId: string; email: string } | null = null;

	const setStatus = (
		state: string,
		text: string,
		attrs: { error?: string | null; duplicate?: string | null; retryAfter?: string | null } = {},
	) => {
		stateName = state;
		elements.status.textContent = text;
		elements.status.setAttribute("data-state", state);
		const pairs: [string, string | null | undefined][] = [
			["data-error", attrs.error],
			["data-duplicate", attrs.duplicate],
			["data-retry-after", attrs.retryAfter],
		];
		for (const [name, value] of pairs) {
			if (value === null || value === undefined) elements.status.removeAttribute(name);
			else elements.status.setAttribute(name, value);
		}
	};
	const restoreDescribedBy = () => {
		if (baseDescribedBy) elements.input.setAttribute("aria-describedby", baseDescribedBy);
		else elements.input.removeAttribute("aria-describedby");
	};

	if (mode === "no-send") {
		elements.button.disabled = false;
		elements.button.textContent = initialLabel;
		stateName = "no-send";
		elements.form.setAttribute("data-enquiry-wired", "no-send");
		onState({ state: "no-send" });
	} else if (!endpointCheck.ok) {
		elements.button.disabled = true;
		elements.button.textContent = initialLabel;
		elements.input.setAttribute("disabled", "");
		setStatus("error", copy.configError, { error: "config" });
		elements.form.setAttribute("data-enquiry-wired", "blocked");
		onState({ state: "error", code: "config" });
	} else {
		elements.button.disabled = false;
		elements.button.textContent = initialLabel;
		stateName = "idle";
		elements.form.setAttribute("data-enquiry-wired", "test");
		onState({ state: "idle" });
	}

	const run = async (): Promise<void> => {
		if (busy) return;
		if (mode === "no-send") {
			setStatus("no-send", copy.noteNoSend);
			onState({ state: "no-send" });
			return;
		}
		if (!endpointCheck.ok) {
			setStatus("error", copy.configError, { error: "config" });
			onState({ state: "error", code: "config" });
			return;
		}
		busy = true;
		try {
			const validation = validateEnquiryEmail(elements.input.value);
			if (!validation.ok) {
				const message =
					validation.code === "required"
						? copy.required
						: validation.code === "too-long"
							? copy.tooLong
							: copy.invalid;
				elements.input.setAttribute("aria-invalid", "true");
				elements.input.setAttribute(
					"aria-describedby",
					[baseDescribedBy, statusId].filter(Boolean).join(" "),
				);
				setStatus("error", message, { error: validation.code });
				try {
					elements.input.focus();
				} catch {
					/* focus is best effort */
				}
				onState({ state: "error", code: "validation", validation: validation.code });
				return;
			}
			elements.input.removeAttribute("aria-invalid");
			restoreDescribedBy();
			elements.input.value = validation.value;
			if (!pending || pending.email !== validation.value) {
				const requestId = (options.idFactory ?? (() => createEnquiryRequestId()))();
				pending = { requestId, email: validation.value };
			}
			const requestId = pending.requestId;
			elements.form.setAttribute("aria-busy", "true");
			elements.button.disabled = true;
			elements.button.textContent = copy.sending;
			setStatus("sending", copy.sending);
			onState({ state: "sending", requestId });
			const outcome = await sendEnquiry({
				email: validation.value,
				requestId,
				endpoint: endpointCheck.endpoint,
				mode,
				locale,
				honeypot: elements.honeypot?.value ?? "",
				marker: options.marker,
				timeoutMs: options.timeoutMs,
				fetchImpl: options.fetchImpl,
				pageHostname,
			});
			if (outcome.ok) {
				pending = null;
				elements.input.value = "";
				elements.input.removeAttribute("aria-invalid");
				restoreDescribedBy();
				setStatus(outcome.duplicate ? "success-duplicate" : "success", copy.testSuccess, {
					duplicate: outcome.duplicate ? "true" : null,
				});
				onState({
					state: outcome.duplicate ? "success-duplicate" : "success",
					status: outcome.status,
					receiptId: outcome.receiptId,
					duplicate: outcome.duplicate,
					requestId,
				});
			} else {
				if (outcome.code === "duplicate") pending = null;
				if (outcome.code === "rejected" || outcome.code === "config") {
					elements.input.removeAttribute("aria-invalid");
				}
				setStatus("error", outcome.message, {
					error: outcome.code,
					retryAfter: outcome.retryAfter !== null && outcome.retryAfter !== undefined ? String(outcome.retryAfter) : null,
				});
				onState({
					state: "error",
					code: outcome.code,
					status: outcome.status,
					retryAfter: outcome.retryAfter ?? null,
					requestId,
				});
			}
		} finally {
			busy = false;
			elements.form.removeAttribute("aria-busy");
			elements.button.disabled = false;
			elements.button.textContent = initialLabel;
		}
	};

	const onSubmit = (event: { preventDefault(): void }) => {
		event.preventDefault();
		void run();
	};
	elements.form.addEventListener("submit", onSubmit);

	return {
		submit: run,
		destroy() {
			elements.form.removeEventListener("submit", onSubmit);
		},
		state: () => stateName,
		pendingRequestId: () => pending?.requestId ?? null,
	};
}
