#!/usr/bin/env node
/**
 * W3 controlled-enquiry checks for the Atlas brochure form, without Chromium.
 *
 * Proves, against a strictly local 127.0.0.1 in-memory sink (no delivery, no third-party
 * request):
 *  - the component SSR markup in EN/ES, default no-send, test mode and fail-closed config;
 *  - accessibility structure (label, describedby, live status, honeypot, button state, unique ids)
 *    and scoped CSS rules validated by lightningcss;
 *  - the platform `/api/forms/<slug>` contract payload/headers and the `website` honeypot;
 *  - validation errors, success, double-submit suppression, retry same-requestId recovery,
 *    lost-response idempotency, duplicate conflict + recovery, rate-limit + Retry-After,
 *    404/400/500/timeout failures, and no external request attempt.
 *
 * Read-only for the running stack (:4348/:4349/:4390); the sink binds an ephemeral
 * 127.0.0.1 port and closes before exit. Use --report, --transcript and --ssr-dir to save
 * evidence. No secrets, customer data or real email addresses are used.
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { startEnquirySink, TEST_ENQUIRY_EMAILS, TEST_ENQUIRY_FORM, TEST_ENQUIRY_SLUG } from "./fixtures/atlas-w3-enquiry-sink.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const frontPkg = join(repo, "front", "package.json");
const requireFront = createRequire(frontPkg);
const arg = (name) => {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
};

const enquiry = await import("../front/src/designs/atlas/lib/enquiry.ts");
const {
	ENQUIRY_MARKER,
	ENQUIRY_REQUEST_PREFIX,
	allowedEnquiryEndpoint,
	buildEnquiryPayload,
	createEnquiryRequestId,
	enquiryCopy,
	sendEnquiry,
	validateEnquiryEmail,
	wireEnquiryForm,
} = enquiry;

const { transform: compileAstro } = await import(pathToFileURL(requireFront.resolve("@astrojs/compiler-rs")).href);
const parse5 = requireFront("parse5");
const lightningcss = requireFront("lightningcss");
const astroRuntime = pathToFileURL(join(dirname(requireFront.resolve("astro/package.json")), "dist/runtime/compiler/index.js")).href;
const astroContainerPath = pathToFileURL(join(dirname(requireFront.resolve("astro/package.json")), "dist/container/index.js")).href;
const { experimental_AstroContainer: AstroContainer } = await import(astroContainerPath);

const componentFile = join(repo, "front/src/designs/atlas/components/EnquiryForm.astro");
const cssFile = join(repo, "front/src/designs/atlas/design-enquiry.css");
const componentSource = readFileSync(componentFile, "utf8");
const cssSource = readFileSync(cssFile, "utf8");

const results = [];
const ok = (label, detail = "") => {
	results.push({ label, pass: true, detail });
	console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`);
};
const fail = (label, detail = "") => {
	results.push({ label, pass: false, detail });
	console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));
const tick = (ms = 0) => new Promise((resolveTick) => setTimeout(resolveTick, ms));

// ---------------------------------------------------------------------------------------------
// Compile and render the actual Astro component through the Astro container (no browser).
// ---------------------------------------------------------------------------------------------
const scratch = join("/home/admin/.cache/opencode-tmp/opencode", `w3-enquiry-${process.pid}`);
mkdirSync(scratch, { recursive: true });
const rawCompiled = compileAstro(componentSource, {
	filename: "EnquiryForm.astro",
	internalURL: astroRuntime,
	resolvePath: (specifier) => specifier,
}).code;
const rewritten = rawCompiled.replace(/^import\s+(.+?)\s+from\s+"([^"]+)";?\s*$/gm, (line, clause, specifier) => {
	if (!specifier.startsWith(".")) return line;
	const [relative, query] = specifier.split("?");
	let target = resolve(dirname(componentFile), relative);
	if (query === "raw") {
		const binding = clause.trim();
		if (!/^[A-Za-z_$][\w$]*$/.test(binding)) throw new Error(`unsupported raw import: ${clause}`);
		return `const ${binding} = ${JSON.stringify(readFileSync(target, "utf8"))};`;
	}
	if (!extname(target)) target += ".ts";
	return `import ${clause} from ${JSON.stringify(pathToFileURL(target).href)};`;
});
const compiledFile = join(scratch, "EnquiryForm.compiled.mjs");
writeFileSync(compiledFile, rewritten, "utf8");
const compiledComponent = await import(`${pathToFileURL(compiledFile).href}?v=${Date.now()}`);
const container = await AstroContainer.create();
async function render(props) {
	return await container.renderToString(compiledComponent.default, { props });
}

function parseFragment(html) {
	return parse5.parseFragment(html);
}
function attr(node, name) {
	return (node.attrs ?? []).find((entry) => entry.name === name)?.value ?? null;
}
function hasAttr(node, name) {
	return (node.attrs ?? []).some((entry) => entry.name === name);
}
function walk(node, visit) {
	visit(node);
	for (const child of node.childNodes ?? []) walk(child, visit);
}
function findAll(root, predicate) {
	const found = [];
	walk(root, (node) => {
		if (node.tagName && predicate(node)) found.push(node);
	});
	return found;
}
function findOne(root, predicate) {
	return findAll(root, predicate)[0] ?? null;
}
function textOf(node) {
	if (node.nodeName === "#text") return node.value ?? "";
	if (node.nodeName === "#comment") return "";
	return (node.childNodes ?? []).map(textOf).join("");
}
const normText = (node) => textOf(node).replace(/\s+/g, " ").trim();
const allText = (root) => normText(root);

// ---------------------------------------------------------------------------------------------
// CSS validation and Atlas scoping.
// ---------------------------------------------------------------------------------------------
function collectCssSelectors(css) {
	const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const selectors = [];
	const visit = (text) => {
		let index = 0;
		while (index < text.length) {
			const open = text.indexOf("{", index);
			if (open === -1) break;
			const prelude = text.slice(index, open).trim();
			let depth = 1;
			let cursor = open + 1;
			for (; cursor < text.length && depth > 0; cursor += 1) {
				if (text[cursor] === "{") depth += 1;
				else if (text[cursor] === "}") depth -= 1;
			}
			const body = text.slice(open + 1, cursor - 1);
			if (prelude.startsWith("@media") || prelude.startsWith("@supports")) visit(body);
			else if (prelude.startsWith("@")) {
				// at-rules without nested selectors (e.g. @import/keyframes) are rejected below
			} else {
				for (const selector of prelude.split(",")) {
					const clean = selector.trim();
					if (clean) selectors.push(clean);
				}
			}
			index = cursor;
		}
	};
	visit(withoutComments);
	return selectors;
}

{
	let parsedCss = null;
	try {
		parsedCss = lightningcss.transform({ filename: "design-enquiry.css", code: Buffer.from(cssSource), minify: true });
	} catch (error) {
		fail("CSS parses with lightningcss", String(error?.message ?? error));
	}
	check(Boolean(parsedCss?.code?.length), "CSS parses with lightningcss");
	const selectors = collectCssSelectors(cssSource);
	const scoped = selectors.length > 0 && selectors.every((selector) => selector.startsWith('html[data-design="atlas"] .ca-enquiry'));
	check(scoped, "every CSS selector is scoped under html[data-design=\"atlas\"] .ca-enquiry", `${selectors.length} selectors`);
	check(!/@import|url\s*\(|https?:\/\//i.test(cssSource), "CSS contains no @import, url() or external reference");
	check(cssSource.includes("@media (prefers-reduced-motion: reduce)") && cssSource.includes("transition: none"), "reduced-motion state removes submit transition");
	check(cssSource.includes("@media (max-width: 560px)") && cssSource.includes("width: 100%"), "phone layout makes submit full-width");
	check(cssSource.includes(":focus-visible") && cssSource.includes('[aria-invalid="true"]') && cssSource.includes(":disabled"), "focus-visible, invalid and disabled states styled");
	check((cssSource.match(/min-height:\s*44px/g) ?? []).length >= 2 && cssSource.includes("font-size: 16px"), "touch targets ≥44px and 16px input font");
	check(!/color-mix/.test(cssSource) && !/https?:/i.test(cssSource), "CSS uses Atlas tokens only, no color hacks or remote URLs");
}

// ---------------------------------------------------------------------------------------------
// Fake DOM used to exercise the real controller without Chromium.
// ---------------------------------------------------------------------------------------------
class FakeElement {
	constructor(node) {
		this.attrs = new Map((node.attrs ?? []).map((entry) => [entry.name, entry.value]));
		this.listeners = new Map();
		this.textContent = normText(node);
		this.value = this.attrs.get("value") ?? "";
		this.disabled = this.attrs.has("disabled");
		this.focusCount = 0;
	}
	getAttribute(name) {
		return this.attrs.has(name) ? this.attrs.get(name) : null;
	}
	setAttribute(name, value) {
		this.attrs.set(name, String(value));
	}
	removeAttribute(name) {
		this.attrs.delete(name);
	}
	addEventListener(type, listener) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(listener);
	}
	removeEventListener(type, listener) {
		const list = this.listeners.get(type);
		if (!list) return;
		const index = list.indexOf(listener);
		if (index >= 0) list.splice(index, 1);
	}
	focus() {
		this.focusCount += 1;
	}
	dispatch(type) {
		const event = {
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
		};
		for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
		return event;
	}
}

function domFromHtml(html) {
	const fragment = parseFragment(html);
	const rootNode = findOne(fragment, (node) => hasAttr(node, "data-enquiry"));
	const formNode = findOne(fragment, (node) => hasAttr(node, "data-enquiry-form"));
	const inputNode = findOne(fragment, (node) => node.tagName === "input" && attr(node, "name") === "email");
	const buttonNode = findOne(fragment, (node) => hasAttr(node, "data-enquiry-submit"));
	const statusNode = findOne(fragment, (node) => hasAttr(node, "data-enquiry-status"));
	const honeypotNode = findOne(fragment, (node) => node.tagName === "input" && attr(node, "name") === "website");
	if (!rootNode || !formNode || !inputNode || !buttonNode || !statusNode) throw new Error("rendered enquiry form missing parts");
	const form = new FakeElement(formNode);
	const input = new FakeElement(inputNode);
	const button = new FakeElement(buttonNode);
	const status = new FakeElement(statusNode);
	const honeypot = new FakeElement(honeypotNode);
	return {
		fragment,
		rootNode,
		formNode,
		inputNode,
		buttonNode,
		statusNode,
		honeypotNode,
		root: new FakeElement(rootNode),
		form,
		input,
		button,
		status,
		honeypot,
	};
}

// ---------------------------------------------------------------------------------------------
// Local sink + guarded fetch: any non-loopback URL is blocked and counted.
// ---------------------------------------------------------------------------------------------
const sink = await startEnquirySink({ ipLimit: 10, retryAfterSeconds: 30, slowDelayMs: 90 });
const externalAttempts = [];
let callRecords = [];
function guardedFetch(url, init) {
	const parsed = new URL(String(url));
	const record = {
		url: parsed.href,
		method: init?.method ?? "GET",
		headers: { ...(init?.headers ?? {}) },
		body: init?.body ?? null,
	};
	callRecords.push(record);
	if (parsed.origin !== sink.origin) {
		externalAttempts.push(parsed.href);
		return Promise.reject(new Error("blocked non-sink request"));
	}
	return fetch(url, init);
}
async function directSinkFetch(url, init = {}) {
	const parsed = new URL(String(url));
	if (parsed.origin !== sink.origin) {
		externalAttempts.push(parsed.href);
		throw new Error("blocked non-sink request");
	}
	return await fetch(url, init);
}

function mount(html, props, options = {}) {
	const dom = domFromHtml(html);
	const stateEvents = [];
	const controller = wireEnquiryForm(
		{ form: dom.form, input: dom.input, button: dom.button, status: dom.status, honeypot: dom.honeypot },
		{
			locale: props.locale ?? "en",
			mode: props.mode ?? "no-send",
			endpoint: options.endpoint !== undefined ? options.endpoint : (attr(dom.rootNode, "data-enquiry-endpoint") ?? null),
			marker: attr(dom.rootNode, "data-enquiry-marker") ?? undefined,
			timeoutMs: options.timeoutMs,
			fetchImpl: guardedFetch,
			idFactory: options.idFactory,
			pageHostname: options.pageHostname ?? "127.0.0.1",
			onState: (event) => stateEvents.push({ ...event }),
		},
	);
	return { dom, controller, stateEvents, html };
}
function uiSnapshot(dom) {
	return {
		rootMode: dom.root.getAttribute("data-enquiry-mode"),
		rootConfigured: dom.root.getAttribute("data-enquiry-configured"),
		statusState: dom.status.getAttribute("data-state"),
		statusError: dom.status.getAttribute("data-error"),
		statusDuplicate: dom.status.getAttribute("data-duplicate"),
		statusRetryAfter: dom.status.getAttribute("data-retry-after"),
		statusText: dom.status.textContent,
		inputValue: dom.input.value,
		inputInvalid: dom.input.getAttribute("aria-invalid"),
		inputDescribedBy: dom.input.getAttribute("aria-describedby"),
		inputFocusCount: dom.input.focusCount,
		buttonDisabled: dom.button.disabled,
		buttonText: dom.button.textContent,
		formBusy: dom.form.getAttribute("aria-busy"),
	};
}
function sinkSnapshot() {
	return {
		submissions: sink.state.submissions.map((entry) => ({
			receiptId: entry.receiptId,
			form: entry.form,
			requestId: entry.requestId,
			email: entry.email,
			behavior: entry.behavior,
			page: entry.page,
		})),
		requests: sink.state.requests.map((entry) => ({
			method: entry.method,
			path: entry.path,
			status: entry.status,
			outcome: entry.outcome,
			email: entry.email,
			requestId: entry.requestId,
			bodyKeys: entry.bodyKeys,
			answerKeys: entry.answerKeys,
			marker: entry.marker,
		})),
	};
}
function requestTranscript(records, fromIndex = 0) {
	return records.slice(fromIndex).map((record) => {
		let parsedBody = null;
		try {
			parsedBody = JSON.parse(record.body);
		} catch {
			parsedBody = null;
		}
		return {
			url: record.url,
			method: record.method,
			headers: {
				"content-type": record.headers["content-type"] ?? null,
				"x-atlas-enquiry-test": record.headers["x-atlas-enquiry-test"] ?? null,
			},
			body: parsedBody,
		};
	});
}
async function waitForState(controller, wanted, timeoutMs = 2000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		if (controller.state() === wanted) return true;
		await tick(5);
	}
	return controller.state() === wanted;
}

const transcript = {
	at: new Date().toISOString(),
	contract: {
		endpoint: "/api/forms/<slug>",
		method: "POST",
		bodyKeys: ["answers", "requestId", "website"],
		answerKeys: ["email"],
		markerHeader: "x-atlas-enquiry-test",
		markerValue: ENQUIRY_MARKER,
		requestIdPrefix: ENQUIRY_REQUEST_PREFIX,
		honeypotField: "website",
	},
	sink: {
		origin: sink.origin,
		slug: TEST_ENQUIRY_SLUG,
		form: TEST_ENQUIRY_FORM,
		allowlist: Object.keys(TEST_ENQUIRY_EMAILS),
		behaviors: TEST_ENQUIRY_EMAILS,
		delivery: "none: in-memory local sink only",
		loopbackOnly: true,
	},
	externalRequests: externalAttempts,
	scenarios: [],
};
const ssrDir = arg("--ssr-dir");
if (ssrDir) mkdirSync(ssrDir, { recursive: true });
const saveSsr = (name, html) => {
	if (ssrDir) writeFileSync(join(ssrDir, name), html, "utf8");
};

// ---------------------------------------------------------------------------------------------
// 1. SSR markup: no-send default EN/ES, unique ids, accessibility structure.
// ---------------------------------------------------------------------------------------------
{
	const htmlEn = await render({ locale: "en" });
	const htmlEs = await render({ locale: "es" });
	saveSsr("ssr-en-no-send.html", htmlEn);
	saveSsr("ssr-es-no-send.html", htmlEs);
	const copyEn = enquiryCopy("en");
	const copyEs = enquiryCopy("es");
	for (const [locale, html, copy] of [
		["en", htmlEn, copyEn],
		["es", htmlEs, copyEs],
	]) {
		const d = domFromHtml(html);
		const root = d.root;
		const inputAttrs = d.inputNode.attrs.map((entry) => entry.name);
		check(attr(d.rootNode, "data-brochure") !== null, `SSR ${locale}: brochure hook present`);
		check(
			root.getAttribute("data-enquiry-mode") === "no-send" &&
				root.getAttribute("data-enquiry-configured") === "false" &&
				!hasAttr(d.rootNode, "data-enquiry-endpoint") &&
				!hasAttr(d.rootNode, "data-enquiry-marker"),
			`SSR ${locale}: default is no-send with no endpoint or marker`,
		);
		check(
			normText(findOne(d.fragment, (n) => n.tagName === "h2")) === copy.title &&
				normText(findOne(d.fragment, (n) => n.tagName === "p" && attr(n, "id") === attr(d.inputNode, "aria-describedby"))) === copy.noteNoSend,
			`SSR ${locale}: localized heading and honest no-send note`,
			`${copy.title} / ${copy.noteNoSend}`,
		);
		check(
			!html.includes(ENQUIRY_MARKER) &&
				!html.includes("/api/forms/") &&
				!/mailto:|https?:\/\/|action=/i.test(html.replace(/<script[^>]*src="[^"]+"[^>]*><\/script>/g, "")),
			`SSR ${locale}: no endpoint, mailto, external URL or action in no-send markup`,
		);
		const label = findOne(d.fragment, (n) => n.tagName === "label" && attr(n, "for") === attr(d.inputNode, "id"));
		check(
			Boolean(label) &&
				normText(label) === copy.emailLabel &&
				attr(d.inputNode, "type") === "email" &&
				attr(d.inputNode, "name") === "email" &&
				hasAttr(d.inputNode, "required") &&
				attr(d.inputNode, "maxlength") === "254" &&
				attr(d.inputNode, "autocomplete") === "email" &&
				attr(d.inputNode, "inputmode") === "email" &&
				attr(d.inputNode, "placeholder") === copy.placeholder,
			`SSR ${locale}: email input has associated localized label and correct attributes`,
		);
		check(
			attr(d.inputNode, "aria-describedby") === `${attr(d.rootNode, "data-enquiry-form-id") ?? "ca-enquiry"}-note` &&
				hasAttr(d.inputNode, "aria-describedby"),
			`SSR ${locale}: input described by the no-send note`,
		);
		check(
			d.button.getAttribute("type") === "submit" && d.button.disabled && d.button.textContent === copy.send,
			`SSR ${locale}: submit starts disabled (no-JS sends nothing), localized label`,
		);
		check(
			d.status.getAttribute("role") === "status" &&
				d.status.getAttribute("aria-live") === "polite" &&
				d.status.getAttribute("aria-atomic") === "true" &&
				d.status.getAttribute("data-state") === "idle" &&
				d.status.textContent === "",
			`SSR ${locale}: empty polite status live region`,
		);
		const honeypotWrap = findOne(d.fragment, (n) => (n.attrs ?? []).some((a) => a.name === "class" && a.value.includes("ca-enquiry__honeypot")));
		check(
			Boolean(honeypotWrap) &&
				attr(honeypotWrap, "aria-hidden") === "true" &&
				attr(d.honeypotNode, "name") === "website" &&
				attr(d.honeypotNode, "tabindex") === "-1" &&
				attr(d.honeypotNode, "autocomplete") === "off",
			`SSR ${locale}: honeypot is off-screen, aria-hidden, tabindex -1, platform field name website`,
		);
		check(
			attr(d.formNode, "novalidate") !== null &&
				attr(d.formNode, "method") === "post" &&
				!hasAttr(d.formNode, "action"),
			`SSR ${locale}: form has no action target; native no-JS submit cannot reach a form endpoint`,
		);
		check(
			html.includes(`<noscript><p class="ca-enquiry__noscript">${copy.jsRequired}</p></noscript>`),
			`SSR ${locale}: noscript explains JavaScript requirement`,
		);
		check(
			(html.match(/<style/g) ?? []).length === 1 && html.includes('html[data-design="atlas"] .ca-enquiry'),
			`SSR ${locale}: component includes scoped Atlas enquiry CSS once`,
		);
		const formIds = findAll(d.fragment, (n) => attr(n, "id") !== null).map((n) => attr(n, "id"));
		check(new Set(formIds).size === formIds.length && formIds.length >= 4, `SSR ${locale}: element ids unique`, formIds.join(","));
		transcript.scenarios.push({
			name: `ssr-${locale}-no-send`,
			kind: "ssr",
			markup: {
				mode: root.getAttribute("data-enquiry-mode"),
				configured: root.getAttribute("data-enquiry-configured"),
				hasEndpoint: hasAttr(d.rootNode, "data-enquiry-endpoint"),
				hasMarker: hasAttr(d.rootNode, "data-enquiry-marker"),
				title: normText(findOne(d.fragment, (n) => n.tagName === "h2")),
				note: copy.noteNoSend,
				buttonDisabled: d.button.disabled,
				inputDescribedBy: attr(d.inputNode, "aria-describedby"),
			},
		});
	}
	const idOne = domFromHtml(await render({ id: "one" }));
	const idTwo = domFromHtml(await render({ id: "two" }));
	const idsOne = findAll(idOne.fragment, (n) => attr(n, "id") !== null).map((n) => attr(n, "id"));
	const idsTwo = findAll(idTwo.fragment, (n) => attr(n, "id") !== null).map((n) => attr(n, "id"));
	check(idsOne.every((id) => !idsTwo.includes(id)) && idsOne.length > 0, "custom id gives disjoint ids across two forms", `${idsOne.length}/${idsTwo.length}`);
}

// ---------------------------------------------------------------------------------------------
// 2. SSR test mode EN/ES and fail-closed configurations.
// ---------------------------------------------------------------------------------------------
{
	const copyEn = enquiryCopy("en");
	const copyEs = enquiryCopy("es");
	for (const [locale, copy] of [
		["en", copyEn],
		["es", copyEs],
	]) {
		const html = await render({ mode: "test", endpoint: sink.url, locale });
		saveSsr(`ssr-${locale}-test.html`, html);
		const d = domFromHtml(html);
		check(
			d.root.getAttribute("data-enquiry-mode") === "test" &&
				d.root.getAttribute("data-enquiry-configured") === "true" &&
				d.root.getAttribute("data-enquiry-endpoint") === sink.url &&
				d.root.getAttribute("data-enquiry-marker") === ENQUIRY_MARKER,
			`SSR ${locale}: test mode renders explicit loopback endpoint + marker`,
		);
		const testNote = findOne(d.fragment, (n) => attr(n, "data-enquiry-test-note") !== null);
		check(normText(testNote) === copy.testNote && normText(findOne(d.fragment, (n) => n.tagName === "h2")) === copy.title, `SSR ${locale}: visible test-mode note and localized title`, copy.testNote);
		check(!hasAttr(d.inputNode, "disabled") && d.button.disabled && d.status.getAttribute("data-state") === "idle", `SSR ${locale}: input enabled, submit awaits JS, status idle`);
		check(!/[?&](https?|mailto):/i.test(html) && !html.includes("wh-events-v1") && !html.includes("helloada"), `SSR ${locale}: no legacy or external endpoint in test markup`);
		transcript.scenarios.push({
			name: `ssr-${locale}-test`,
			kind: "ssr",
			markup: {
				mode: "test",
				configured: true,
				endpoint: d.root.getAttribute("data-enquiry-endpoint"),
				marker: d.root.getAttribute("data-enquiry-marker"),
				testNote: copy.testNote,
				buttonDisabled: d.button.disabled,
			},
		});
	}
	const blocked = await render({ mode: "test", endpoint: "https://example.com/api/forms/atlas-brochure-test", locale: "en" });
	saveSsr("ssr-blocked-external.html", blocked);
	const blockedDom = domFromHtml(blocked);
	check(
		blockedDom.root.getAttribute("data-enquiry-mode") === "test" &&
			blockedDom.root.getAttribute("data-enquiry-configured") === "false" &&
			!hasAttr(blockedDom.rootNode, "data-enquiry-endpoint") &&
			!hasAttr(blockedDom.rootNode, "data-enquiry-marker") &&
			!blocked.includes("https://example.com"),
		"SSR fail-closed: external endpoint omitted from markup",
	);
	check(
		blockedDom.input.disabled &&
			blockedDom.button.disabled &&
			blockedDom.status.getAttribute("data-state") === "error" &&
			blockedDom.status.getAttribute("data-error") === "config" &&
			blockedDom.status.textContent === copyEn.configError,
		"SSR fail-closed: controls disabled and localized config error shown",
	);
	for (const bad of [
		"http://127.0.0.1:99999/api/forms/atlas-brochure-test",
		"https://127.0.0.1:1234/api/forms/atlas-brochure-test",
		"http://user@127.0.0.1:1234/api/forms/atlas-brochure-test",
		"http://127.0.0.1:1234/api/forms/atlas-brochure-test?x=1",
		"/api/forms/Bad_Slug",
		"javascript:alert(1)",
		"",
	]) {
		const result = allowedEnquiryEndpoint(bad, "test", { pageHostname: "127.0.0.1" });
		check(!result.ok, `endpoint guard rejects ${JSON.stringify(bad)}`);
	}
	check(
		allowedEnquiryEndpoint("/api/forms/atlas-brochure-test", "test", { pageHostname: "127.0.0.1" }).ok &&
			!allowedEnquiryEndpoint("/api/forms/atlas-brochure-test", "test", { pageHostname: "atlas.example" }).ok &&
			!allowedEnquiryEndpoint(sink.url, "no-send", { pageHostname: "127.0.0.1" }).ok,
		"endpoint guard allows loopback relative/absolute only in test mode, refuses non-loopback page and no-send",
	);
	transcript.scenarios.push({
		name: "ssr-blocked-external",
		kind: "ssr",
		markup: {
			mode: "test",
			configured: false,
			hasEndpoint: hasAttr(blockedDom.rootNode, "data-enquiry-endpoint"),
			inputDisabled: blockedDom.input.disabled,
			buttonDisabled: blockedDom.button.disabled,
			statusState: blockedDom.status.getAttribute("data-state"),
			statusError: blockedDom.status.getAttribute("data-error"),
			statusText: blockedDom.status.textContent,
		},
	});
}

// ---------------------------------------------------------------------------------------------
// 3. No-send controller: never fetches; presses show honest note.
// ---------------------------------------------------------------------------------------------
{
	for (const [locale, copy] of [
		["en", enquiryCopy("en")],
		["es", enquiryCopy("es")],
	]) {
		const mountPoint = mount(await render({ locale }), { locale }, { endpoint: sink.url });
		const before = callRecords.length;
		check(mountPoint.controller.state() === "no-send" && !mountPoint.dom.button.disabled, `controller ${locale}: wire enables no-send button, state no-send`);
		mountPoint.dom.input.value = "brochure-test@example.test";
		const event = mountPoint.dom.form.dispatch("submit");
		await tick();
		check(event.defaultPrevented, `controller ${locale}: submit event is always prevented`);
		check(
			callRecords.length === before &&
				sink.state.requests.length === 0 &&
				mountPoint.dom.status.getAttribute("data-state") === "no-send" &&
				mountPoint.dom.status.textContent === copy.noteNoSend &&
				mountPoint.dom.input.value === "brochure-test@example.test" &&
				!mountPoint.dom.button.disabled,
			`controller ${locale}: no-send makes 0 network requests and shows the honest note`,
			`${mountPoint.dom.status.textContent}`,
		);
		transcript.scenarios.push({
			name: `controller-${locale}-no-send`,
			kind: "controller",
			requests: callRecords.length - before,
			ui: uiSnapshot(mountPoint.dom),
			stateEvents: mountPoint.stateEvents,
		});
	}
}

// ---------------------------------------------------------------------------------------------
// 4. Controller fail-closed: relative endpoint on non-loopback page and external endpoint.
// ---------------------------------------------------------------------------------------------
{
	const relativeHtml = await render({ mode: "test", endpoint: "/api/forms/atlas-brochure-test", locale: "en" });
	const relativeMount = mount(relativeHtml, { mode: "test", endpoint: "/api/forms/atlas-brochure-test", locale: "en" }, { pageHostname: "atlas.example" });
	const before = callRecords.length;
	relativeMount.dom.input.value = "brochure-test@example.test";
	await relativeMount.controller.submit();
	check(
		callRecords.length === before &&
			relativeMount.dom.button.disabled &&
			relativeMount.dom.status.getAttribute("data-state") === "error" &&
			relativeMount.dom.status.getAttribute("data-error") === "config" &&
			relativeMount.dom.status.textContent === enquiryCopy("en").configError,
		"controller fail-closed: relative endpoint on non-loopback page never fetches",
	);
	transcript.scenarios.push({
		name: "controller-relative-non-loopback-blocked",
		kind: "controller",
		requests: callRecords.length - before,
		ui: uiSnapshot(relativeMount.dom),
		stateEvents: relativeMount.stateEvents,
	});
	const externalHtml = await render({ mode: "test", endpoint: "https://example.com/api/forms/atlas-brochure-test", locale: "en" });
	const externalMount = mount(externalHtml, { mode: "test", endpoint: "https://example.com/api/forms/atlas-brochure-test", locale: "en" });
	externalMount.dom.input.value = "brochure-test@example.test";
	await externalMount.controller.submit();
	check(callRecords.length === before && externalAttempts.length === 0, "controller fail-closed: external endpoint never passed to fetch");
}

// ---------------------------------------------------------------------------------------------
// 5. Validation errors EN/ES + accessibility attributes/focus.
// ---------------------------------------------------------------------------------------------
{
	for (const [locale, copy] of [
		["en", enquiryCopy("en")],
		["es", enquiryCopy("es")],
	]) {
		const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale }), { mode: "test", endpoint: sink.url, locale });
		const before = callRecords.length;
		const noteId = mountPoint.dom.input.getAttribute("aria-describedby");
		const statusId = mountPoint.dom.status.getAttribute("id");
		mountPoint.dom.input.value = "";
		await mountPoint.controller.submit();
		check(
			callRecords.length === before &&
				mountPoint.dom.status.getAttribute("data-state") === "error" &&
				mountPoint.dom.status.getAttribute("data-error") === "required" &&
				mountPoint.dom.status.textContent === copy.required &&
				mountPoint.dom.input.getAttribute("aria-invalid") === "true" &&
				mountPoint.dom.input.getAttribute("aria-describedby").includes(noteId) &&
				mountPoint.dom.input.getAttribute("aria-describedby").includes(statusId) &&
				mountPoint.dom.input.focusCount === 1 &&
				!mountPoint.dom.button.disabled &&
				mountPoint.dom.form.getAttribute("aria-busy") === null,
			`validation ${locale}: empty email fails locally with localized error, focus and aria-invalid/describedby`,
			copy.required,
		);
		mountPoint.dom.input.value = "not-an-email";
		await mountPoint.controller.submit();
		check(
			callRecords.length === before &&
				mountPoint.dom.status.getAttribute("data-error") === "invalid" &&
				mountPoint.dom.status.textContent === copy.invalid &&
				mountPoint.dom.input.focusCount === 2,
			`validation ${locale}: malformed email fails locally`,
		);
		mountPoint.dom.input.value = `${"a".repeat(250)}@b.co`;
		await mountPoint.controller.submit();
		check(
			callRecords.length === before &&
				mountPoint.dom.status.getAttribute("data-error") === "too-long" &&
				mountPoint.dom.status.textContent === copy.tooLong,
			`validation ${locale}: over-254-char email fails locally`,
		);
		transcript.scenarios.push({
			name: `validation-${locale}`,
			kind: "controller",
			requests: callRecords.length - before,
			ui: uiSnapshot(mountPoint.dom),
			stateEvents: mountPoint.stateEvents,
		});
	}
	check(
		validateEnquiryEmail("  Brochure-Test@Example.Test  ").ok &&
			validateEnquiryEmail("a@b.c").ok &&
			!validateEnquiryEmail("a@b").ok &&
			!validateEnquiryEmail("a b@c.co").ok &&
			!validateEnquiryEmail("a@b.co\n").ok === false,
		"email validation mirrors trimmed/control-stripped platform rules",
	);
	check(
		buildEnquiryPayload("brochure-test@example.test", `${ENQUIRY_REQUEST_PREFIX}abc`, "").answers &&
			Object.keys(buildEnquiryPayload("x@y.co", `${ENQUIRY_REQUEST_PREFIX}abc`, "")).sort().join(",") === "answers,requestId,website" &&
			Object.keys(buildEnquiryPayload("x@y.co", `${ENQUIRY_REQUEST_PREFIX}abc`, "").answers).join(",") === "email" &&
			!JSON.stringify(buildEnquiryPayload("x@y.co", `${ENQUIRY_REQUEST_PREFIX}abc`, "")).includes("turnstile"),
		"platform payload has only answers.email, requestId and empty website; no extra body fields",
	);
	check(
		/^w3-test-/.test(createEnquiryRequestId()) && createEnquiryRequestId().length <= 100 && /^w3-test-fixed-id$/.test(createEnquiryRequestId("fixed-id")),
		"request id carries w3-test- test prefix and fits platform 100-char limit",
	);
}

// ---------------------------------------------------------------------------------------------
// 6. Success EN/ES against the marked local sink.
// ---------------------------------------------------------------------------------------------
{
	for (const [locale, copy] of [
		["en", enquiryCopy("en")],
		["es", enquiryCopy("es")],
	]) {
		sink.reset({ ipLimit: 10 });
		const beforeCalls = callRecords.length;
		const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale }), { mode: "test", endpoint: sink.url, locale });
		mountPoint.dom.input.value = "brochure-test@example.test";
		await mountPoint.controller.submit();
		const request = requestTranscript(callRecords, beforeCalls)[0];
		const snap = uiSnapshot(mountPoint.dom);
		check(
			callRecords.length - beforeCalls === 1 &&
				request.url === sink.url &&
				request.method === "POST" &&
				request.headers["content-type"] === "application/json" &&
				request.headers["x-atlas-enquiry-test"] === ENQUIRY_MARKER &&
				Object.keys(request.body).sort().join(",") === "answers,requestId,website" &&
				Object.keys(request.body.answers).join(",") === "email" &&
				request.body.answers.email === "brochure-test@example.test" &&
				request.body.requestId.startsWith(ENQUIRY_REQUEST_PREFIX) &&
				request.body.website === "",
			`success ${locale}: one marked POST to loopback sink with exact platform contract body`,
			request.url,
		);
		check(
			sink.state.requests.length === 1 &&
				sink.state.requests[0].status === 202 &&
				sink.state.submissions.length === 1 &&
				sink.state.submissions[0].email === "brochure-test@example.test" &&
				sink.state.requests[0].marker === true,
			`success ${locale}: sink stored exactly one submission after marker/allowlist validation`,
		);
		check(
			snap.statusState === "success" &&
				snap.statusText === copy.testSuccess &&
				snap.inputValue === "" &&
				snap.inputInvalid === null &&
				snap.buttonDisabled === false &&
				snap.formBusy === null &&
				mountPoint.controller.state() === "success",
			`success ${locale}: localized success, input cleared, button restored, aria-busy cleared`,
		);
		check(
			mountPoint.stateEvents.some((event) => event.state === "sending" && event.requestId === request.body.requestId) &&
				mountPoint.stateEvents.some((event) => event.state === "success" && event.receiptId === sink.state.submissions[0].receiptId),
			`success ${locale}: state events include sending + success receipt`,
		);
		transcript.scenarios.push({
			name: `success-${locale}`,
			kind: "controller",
			requests: requestTranscript(callRecords, beforeCalls),
			responses: sinkSnapshot().requests,
			submissions: sinkSnapshot().submissions,
			ui: snap,
			stateEvents: mountPoint.stateEvents,
		});
	}
	check(externalAttempts.length === 0, "success scenarios made 0 external request attempts");
}

// ---------------------------------------------------------------------------------------------
// 7. Double-submit suppression (one in-flight request, button disabled, aria-busy).
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 10 });
	const beforeCalls = callRecords.length;
	const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	mountPoint.dom.input.value = "slow-ok-test@example.test";
	mountPoint.dom.form.dispatch("submit");
	mountPoint.dom.form.dispatch("submit");
	mountPoint.controller.submit();
	const inFlight = uiSnapshot(mountPoint.dom);
	check(
		callRecords.length - beforeCalls === 1 &&
			inFlight.statusState === "sending" &&
			inFlight.statusText === enquiryCopy("en").sending &&
			inFlight.buttonDisabled === true &&
			inFlight.buttonText === enquiryCopy("en").sending &&
			inFlight.formBusy === "true",
		"double submit: two submit events + direct submit while pending issue exactly one request; button disabled + aria-busy + sending status",
	);
	const finished = await waitForState(mountPoint.controller, "success");
	check(
		finished &&
			callRecords.length - beforeCalls === 1 &&
			sink.state.submissions.length === 1 &&
			uiSnapshot(mountPoint.dom).buttonDisabled === false &&
			uiSnapshot(mountPoint.dom).formBusy === null,
		"double submit: one stored submission, controls restored after completion",
	);
	transcript.scenarios.push({
		name: "double-submit-suppressed",
		kind: "controller",
		requests: requestTranscript(callRecords, beforeCalls),
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: uiSnapshot(mountPoint.dom),
		stateEvents: mountPoint.stateEvents,
	});
}

// ---------------------------------------------------------------------------------------------
// 8. Retry/recovery after 503: reuses same requestId, succeeds once stored.
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 10 });
	const beforeCalls = callRecords.length;
	const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	mountPoint.dom.input.value = "retry-test@example.test";
	await mountPoint.controller.submit();
	const first = uiSnapshot(mountPoint.dom);
	const pendingId = mountPoint.controller.pendingRequestId();
	check(
		first.statusState === "error" &&
			first.statusError === "retry" &&
			first.statusText === enquiryCopy("en").retry &&
			first.inputValue === "retry-test@example.test" &&
			first.buttonDisabled === false &&
			typeof pendingId === "string" &&
			sinkSnapshot().requests[0].status === 503 &&
			sinkSnapshot().submissions.length === 0,
		"retry: first 503 shows localized retry message, preserves email/button, stores nothing",
	);
	await mountPoint.controller.submit();
	const requests = requestTranscript(callRecords, beforeCalls);
	check(
		requests.length === 2 &&
			requests[0].body.requestId === requests[1].body.requestId &&
			requests[0].body.requestId === pendingId &&
			sinkSnapshot().requests.map((entry) => entry.status).join(",") === "503,202" &&
			sinkSnapshot().submissions.length === 1 &&
			uiSnapshot(mountPoint.dom).statusState === "success" &&
			mountPoint.controller.state() === "success",
		"retry: second attempt reuses same requestId and recovers to one stored submission",
	);
	transcript.scenarios.push({
		name: "retry-recovery-503",
		kind: "controller",
		requests,
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: uiSnapshot(mountPoint.dom),
		stateEvents: mountPoint.stateEvents,
	});
}

// ---------------------------------------------------------------------------------------------
// 9. Lost-response idempotency: stored on 503, retry same requestId returns duplicate 202.
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 10 });
	const beforeCalls = callRecords.length;
	const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	mountPoint.dom.input.value = "lost-response-test@example.test";
	await mountPoint.controller.submit();
	const first = uiSnapshot(mountPoint.dom);
	check(
		first.statusState === "error" &&
			sinkSnapshot().submissions.length === 1 &&
			sinkSnapshot().requests[0].status === 503 &&
			sinkSnapshot().requests[0].outcome === "stored but response lost",
		"lost response: sink stores submission then returns 503; client shows retryable error",
	);
	const pendingId = mountPoint.controller.pendingRequestId();
	check(typeof pendingId === "string" && pendingId === sinkSnapshot().submissions[0].requestId, "lost response: pending retry id matches stored requestId");
	await mountPoint.controller.submit();
	const requests = requestTranscript(callRecords, beforeCalls);
	const second = uiSnapshot(mountPoint.dom);
	check(
		requests.length === 2 &&
			requests[0].body.requestId === requests[1].body.requestId &&
			sinkSnapshot().requests.map((entry) => entry.status).join(",") === "503,202" &&
			sinkSnapshot().requests[1].outcome === "duplicate replay" &&
			sinkSnapshot().submissions.length === 1 &&
			second.statusState === "success-duplicate" &&
			second.statusDuplicate === "true" &&
			second.inputValue === "" &&
			mountPoint.controller.pendingRequestId() === null,
		"lost response: same requestId retry returns same receipt as duplicate, still one stored submission, UI reports success-duplicate",
	);
	transcript.scenarios.push({
		name: "lost-response-idempotent-retry",
		kind: "controller",
		requests,
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: second,
		stateEvents: mountPoint.stateEvents,
	});
}

// ---------------------------------------------------------------------------------------------
// 10. Duplicate conflict: same requestId + different email = 409, no extra store; recover with new id.
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 10 });
	const beforeCalls = callRecords.length;
	let nextId = 0;
	const idFactory = () => {
		nextId += 1;
		if (nextId <= 2) return `${ENQUIRY_REQUEST_PREFIX}fixed-conflict`;
		return `${ENQUIRY_REQUEST_PREFIX}recovered-${nextId}`;
	};
	const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" }, { idFactory });
	mountPoint.dom.input.value = "conflict-test@example.test";
	await mountPoint.controller.submit();
	mountPoint.dom.input.value = "brochure-test@example.test";
	await mountPoint.controller.submit();
	const conflict = uiSnapshot(mountPoint.dom);
	check(
		sinkSnapshot().requests.map((entry) => entry.status).join(",") === "202,409" &&
			sinkSnapshot().submissions.length === 1 &&
			conflict.statusState === "error" &&
			conflict.statusError === "duplicate" &&
			conflict.statusText === enquiryCopy("en").duplicate &&
			conflict.inputValue === "brochure-test@example.test" &&
			conflict.buttonDisabled === false &&
			mountPoint.controller.pendingRequestId() === null,
		"duplicate conflict: 409 shows localized duplicate message, preserves input, clears pending id, no extra store",
	);
	await mountPoint.controller.submit();
	const requests = requestTranscript(callRecords, beforeCalls);
	check(
		requests.length === 3 &&
			requests[0].body.requestId === requests[1].body.requestId &&
			requests[2].body.requestId !== requests[1].body.requestId &&
			sinkSnapshot().requests[2].status === 202 &&
			sinkSnapshot().submissions.length === 2 &&
			mountPoint.controller.state() === "success",
		"duplicate conflict recovery: next submit uses a fresh requestId and succeeds",
	);
	transcript.scenarios.push({
		name: "duplicate-conflict-and-recovery",
		kind: "controller",
		requests,
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: uiSnapshot(mountPoint.dom),
		stateEvents: mountPoint.stateEvents,
	});
}

// ---------------------------------------------------------------------------------------------
// 11. Rate limit: 429 + Retry-After, localized message, nothing stored, button recoverable.
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 2 });
	const beforeCalls = callRecords.length;
	const mountPoint = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	mountPoint.dom.input.value = "limit-test@example.test";
	await mountPoint.controller.submit();
	mountPoint.dom.input.value = "limit-test@example.test";
	await mountPoint.controller.submit();
	mountPoint.dom.input.value = "limit-test@example.test";
	await mountPoint.controller.submit();
	const limited = uiSnapshot(mountPoint.dom);
	check(
		sinkSnapshot().requests.map((entry) => entry.status).join(",") === "202,202,429" &&
			sinkSnapshot().submissions.length === 2 &&
			limited.statusState === "error" &&
			limited.statusError === "rate-limited" &&
			limited.statusRetryAfter === "30" &&
			limited.statusText.includes("30 seconds") &&
			limited.inputValue === "limit-test@example.test" &&
			limited.buttonDisabled === false,
		"rate limit: third attempt gets 429 + Retry-After 30, localized message includes 30 seconds, input preserved, no third store",
		`${limited.statusText}`,
	);
	transcript.scenarios.push({
		name: "rate-limit-429",
		kind: "controller",
		requests: requestTranscript(callRecords, beforeCalls),
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: limited,
		stateEvents: mountPoint.stateEvents,
	});
	sink.reset({ ipLimit: 10 });
}

// ---------------------------------------------------------------------------------------------
// 12. Error classes: honeypot 400, unavailable 404, persistent 500, timeout + recovery.
// ---------------------------------------------------------------------------------------------
{
	// Honeypot rejection.
	sink.reset({ ipLimit: 10 });
	const beforeCalls = callRecords.length;
	const honeypotMount = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	honeypotMount.dom.input.value = "brochure-test@example.test";
	honeypotMount.dom.honeypot.value = "local-test-bot";
	await honeypotMount.controller.submit();
	const hp = uiSnapshot(honeypotMount.dom);
	check(
		honeypotMount.dom.honeypot.value === "local-test-bot" &&
			sinkSnapshot().requests[0]?.status === 400 &&
			sinkSnapshot().requests[0]?.outcome === "honeypot rejected" &&
			sinkSnapshot().submissions.length === 0 &&
			hp.statusState === "error" &&
			hp.statusError === "rejected" &&
			hp.statusText === enquiryCopy("en").rejected &&
			hp.inputValue === "brochure-test@example.test" &&
			!hp.buttonDisabled,
		"honeypot: filled website yields server 400, localized rejected message, no store, input preserved",
	);
	transcript.scenarios.push({
		name: "honeypot-rejected",
		kind: "controller",
		requests: requestTranscript(callRecords, beforeCalls),
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: hp,
		stateEvents: honeypotMount.stateEvents,
	});

	// Unknown/unavailable form slug returns 404.
	sink.reset({ ipLimit: 10 });
	const unavailableUrl = `${sink.origin}/api/forms/not-allowlisted-test`;
	const unavailableMount = mount(
		await render({ mode: "test", endpoint: unavailableUrl, locale: "en" }),
		{ mode: "test", endpoint: unavailableUrl, locale: "en" },
	);
	unavailableMount.dom.input.value = "brochure-test@example.test";
	await unavailableMount.controller.submit();
	const unavailable = uiSnapshot(unavailableMount.dom);
	check(
		sinkSnapshot().requests[0]?.status === 404 &&
			sinkSnapshot().submissions.length === 0 &&
			unavailable.statusState === "error" &&
			unavailable.statusError === "unavailable" &&
			unavailable.statusText === enquiryCopy("en").unavailable &&
			!unavailable.buttonDisabled,
		"unavailable form: 404 maps to localized unavailable message, no store",
	);
	transcript.scenarios.push({
		name: "unavailable-404",
		kind: "controller",
		requests: requestTranscript(callRecords, callRecords.length - 1),
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: unavailable,
		stateEvents: unavailableMount.stateEvents,
	});

	// Persistent 500: retryable, same requestId, never reports success.
	sink.reset({ ipLimit: 10 });
	const beforeFail = callRecords.length;
	const failMount = mount(await render({ mode: "test", endpoint: sink.url, locale: "en" }), { mode: "test", endpoint: sink.url, locale: "en" });
	failMount.dom.input.value = "fail-test@example.test";
	await failMount.controller.submit();
	const failFirst = mountPointState(failMount.controller);
	await failMount.controller.submit();
	const failSnap = uiSnapshot(failMount.dom);
	check(
		failFirst === "error" &&
			sinkSnapshot().requests.map((entry) => entry.status).join(",") === "500,500" &&
			sinkSnapshot().submissions.length === 0 &&
			failSnap.statusState === "error" &&
			failSnap.statusError === "retry" &&
			failSnap.inputValue === "fail-test@example.test" &&
			!failSnap.buttonDisabled &&
			requestTranscript(callRecords, beforeFail).every((entry) => entry.body.requestId === requestTranscript(callRecords, beforeFail)[0].body.requestId),
		"persistent 500: stays error, reuses same requestId, stores nothing, never claims success",
	);
	transcript.scenarios.push({
		name: "persistent-500",
		kind: "controller",
		requests: requestTranscript(callRecords, beforeFail),
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: failSnap,
		stateEvents: failMount.stateEvents,
	});

	// Timeout on slow first response, then same-requestId recovery.
	sink.reset({ ipLimit: 10 });
	const beforeTimeout = callRecords.length;
	const timeoutMount = mount(
		await render({ mode: "test", endpoint: sink.url, locale: "en" }),
		{ mode: "test", endpoint: sink.url, locale: "en" },
		{ timeoutMs: 30 },
	);
	timeoutMount.dom.input.value = "slow-once-test@example.test";
	await timeoutMount.controller.submit();
	const timedOut = uiSnapshot(timeoutMount.dom);
	const timedOutState = mountPointState(timeoutMount.controller);
	await tick(120);
	await timeoutMount.controller.submit();
	const timeoutRequests = requestTranscript(callRecords, beforeTimeout);
	check(
		timedOutState === "error" &&
			timedOut.statusError === "retry" &&
			timedOut.inputValue === "slow-once-test@example.test" &&
			!timedOut.buttonDisabled &&
			timeoutRequests.length === 2 &&
			timeoutRequests[0].body.requestId === timeoutRequests[1].body.requestId &&
			sinkSnapshot().submissions.length === 1 &&
			uiSnapshot(timeoutMount.dom).statusState === "success-duplicate",
		"timeout: slow response aborts to retryable error, same requestId retry recovers duplicate 202 with one stored submission",
	);
	transcript.scenarios.push({
		name: "timeout-then-idempotent-recovery",
		kind: "controller",
		requests: timeoutRequests,
		responses: sinkSnapshot().requests,
		submissions: sinkSnapshot().submissions,
		ui: timedOut,
		uiAfterRetry: uiSnapshot(timeoutMount.dom),
		stateEvents: timeoutMount.stateEvents,
	});
	function mountPointState(controller) {
		return controller.state();
	}
}

// ---------------------------------------------------------------------------------------------
// 13. Sink contract guards (direct local probes): marker, slug, allowlist, method, keys, bad JSON.
// ---------------------------------------------------------------------------------------------
{
	sink.reset({ ipLimit: 10 });
	const goodBody = {
		answers: { email: "brochure-test@example.test" },
		requestId: `${ENQUIRY_REQUEST_PREFIX}direct-probe`,
		website: "",
	};
	const probes = [];
	const call = async (name, url, init, expectedStatus, checkBodyFn) => {
		const response = await directSinkFetch(url, init);
		const text = await response.text();
		let body = null;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			body = text;
		}
		const pass = response.status === expectedStatus && (!checkBodyFn || checkBodyFn(response, body));
		check(pass, `sink probe: ${name}`, `HTTP ${response.status}`);
		probes.push({ name, status: response.status, body, expectedStatus });
		return { response, body };
	};
	const markedHeaders = { "content-type": "application/json", "x-atlas-enquiry-test": ENQUIRY_MARKER };
	await call("GET is 405 with Allow: POST", sink.url, { method: "GET" }, 405, (res) => res.headers.get("allow") === "POST");
	await call("unknown slug is 404", `${sink.origin}/api/forms/not-a-form`, { method: "POST", headers: markedHeaders, body: JSON.stringify(goodBody) }, 404);
	await call("missing test marker is 403", sink.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(goodBody) }, 403);
	await call("wrong test marker is 403", sink.url, { method: "POST", headers: { "content-type": "application/json", "x-atlas-enquiry-test": "not-the-marker" }, body: JSON.stringify(goodBody) }, 403);
	await call("non-allowlisted address is 422", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: `${ENQUIRY_REQUEST_PREFIX}probe-unlisted`, answers: { email: "not-allowlisted@example.test" } }) }, 422);
	await call("requestId without w3-test prefix is 400", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: "plain-request-id" }) }, 400);
	await call("unknown body key is 400", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: `${ENQUIRY_REQUEST_PREFIX}probe-extra`, extra: 1 }) }, 400);
	await call("unknown answer key is 400", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: `${ENQUIRY_REQUEST_PREFIX}probe-answer`, answers: { email: "brochure-test@example.test", name: "Test" } }) }, 400);
	await call("honeypot answer is 400", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: `${ENQUIRY_REQUEST_PREFIX}probe-hp`, website: "spam" }) }, 400);
	await call("invalid JSON is 400", sink.url, { method: "POST", headers: markedHeaders, body: "{not json" }, 400);
	await call("malformed email is 400", sink.url, { method: "POST", headers: markedHeaders, body: JSON.stringify({ ...goodBody, requestId: `${ENQUIRY_REQUEST_PREFIX}probe-email`, answers: { email: "not-an-email" } }) }, 400);
	check(sinkSnapshot().submissions.length === 0, "sink probes stored 0 submissions");
	transcript.scenarios.push({ name: "sink-contract-guards", kind: "sink-probes", probes, submissions: sinkSnapshot().submissions });
	check(externalAttempts.length === 0, "sink probes made 0 external request attempts");
}

// ---------------------------------------------------------------------------------------------
// 14. Static contract alignment with the current platform form intake (read-only check).
// ---------------------------------------------------------------------------------------------
{
	const platformRoute = "/home/admin/headless-platform/site/src/pages/api/forms/[slug].ts";
	const platformDelivery = "/home/admin/headless-platform/site/src/lib/form-delivery.ts";
	if (existsSync(platformRoute) && existsSync(platformDelivery)) {
		const routeSource = readFileSync(platformRoute, "utf8");
		const deliverySource = readFileSync(platformDelivery, "utf8");
		check(
			deliverySource.includes('HONEYPOT = "website"') &&
				["answers", "requestId", "turnstileToken", "website"].every((key) => routeSource.includes(key)) &&
				routeSource.includes("status: 202") &&
				routeSource.includes("429"),
			"platform form intake contract keys/honeypot are matched by the local sink (read-only source check)",
		);
	} else {
		ok("platform form intake source not present on this host; contract fixture used", "optional");
	}
	check(
		!componentSource.includes("/wh-events-v1") &&
			!componentSource.includes("/api/helloada/forms") &&
			!componentSource.includes("mailto:") &&
			componentSource.includes("wireEnquiryForm") &&
			componentSource.includes("mode === \"test\""),
		"component uses the current generic form contract, never legacy wh-events/helloada/mailto",
	);
	check(
		!externalAttempts.length && sink.origin.startsWith("http://127.0.0.1:") && callRecords.every((record) => new URL(record.url).origin === sink.origin),
		"every recorded request targeted the local 127.0.0.1 test sink; 0 external attempts",
		`${callRecords.length} local requests`,
	);
}

await sink.close();

const failed = results.filter((result) => !result.pass);
const report = {
	at: new Date().toISOString(),
	total: results.length,
	passed: results.length - failed.length,
	failed: failed.length,
	results,
	summary: {
		localSink: sink.origin,
		localRequests: callRecords.length,
		externalAttempts: externalAttempts.length,
		scenarios: transcript.scenarios.length,
	},
};
const reportPath = arg("--report");
if (reportPath) {
	mkdirSync(dirname(resolve(reportPath)), { recursive: true });
	writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}
const transcriptPath = arg("--transcript");
if (transcriptPath) {
	mkdirSync(dirname(resolve(transcriptPath)), { recursive: true });
	writeFileSync(transcriptPath, `${JSON.stringify(transcript, null, 2)}\n`, "utf8");
}
console.log(`\nW3 enquiry: ${report.passed}/${report.total} passed, ${report.failed} failed; ${callRecords.length} local requests, ${externalAttempts.length} external attempts`);
process.exit(failed.length ? 1 : 0);
