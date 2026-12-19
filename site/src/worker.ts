/**
 * The site's Worker: EmDash's, with one guard in front.
 *
 * EmDash's setup routes take no credentials: whoever calls them first on a fresh site sets it
 * up (and could create its first admin). A hosted site is set up by the platform only, so
 * every write under /_emdash/api/setup needs a platform administrator token. Reading the
 * setup status stays open: the platform's first request reads it, and it reveals nothing.
 */
import { createScheduledHandler, EmDashWorker } from "@emdash-cms/cloudflare/worker";
import { DurableObject, exports } from "cloudflare:workers";

import { platformAuth } from "./auth/config";
import { HEADER, verifyPlatformToken } from "./auth/weareheadless";
import { handlePlatformAssets } from "./lib/platform-assets";

const SETUP = "/_emdash/api/setup";
/**
 * The content manager wears weareheadless's look: always dark, black and glass, cyan focus,
 * violet actions. EmDash's admin reads its colours from CSS variables, so this only sets them.
 */
const ADMIN_LOOK = `<script>try{localStorage.setItem("emdash-theme","dark")}catch(e){}document.documentElement.setAttribute("data-mode","dark")</script>
<style>
:root,:root[data-mode=dark]{color-scheme:dark;
--color-kumo-canvas:#04050a;--color-kumo-base:#0a0d15;--color-kumo-elevated:#10141f;--color-kumo-recessed:#06080d;
--color-kumo-tint:rgba(255,255,255,.04);--color-kumo-fill:rgba(255,255,255,.06);--color-kumo-interact:rgba(255,255,255,.09);
--color-kumo-line:rgba(255,255,255,.08);--color-kumo-hairline:rgba(255,255,255,.06);
--color-kumo-brand:#7d6cf6;--color-kumo-brand-hover:#9d8cff;--color-kumo-focus:#22e6f0;--color-kumo-info:#22e6f0;
--color-emdash-hover:rgba(255,255,255,.05);--emdash-editor-surface:#0a0d15}
html,body{background:#04050a!important}
body{background-image:radial-gradient(40vw 40vw at 90% -10%,rgba(34,230,240,.08),transparent 60%),radial-gradient(40vw 40vw at 0% 110%,rgba(157,140,255,.08),transparent 60%)!important;background-attachment:fixed!important}
::selection{background:rgba(34,230,240,.3)}
</style>`;

/** The app shows the owner's site next to the chat, so public pages may be framed by it. */
const APP_ORIGIN = "https://app.weareheadless.com";
const PLATFORM_ADMIN = 50;

async function isPlatformAdmin(request: Request): Promise<boolean> {
	const token = request.headers.get(HEADER);
	if (!token) return false;
	try {
		return (await verifyPlatformToken(token, platformAuth)).role === PLATFORM_ADMIN;
	} catch {
		return false;
	}
}

/**
 * EmDash's maintenance (scheduled publishing, plugin cron) runs once a minute. A site in a
 * Workers for Platforms namespace has no Cron Triggers, so each site keeps its own clock: one
 * Durable Object whose alarm calls the site's tick every minute. Any request arms it (once per
 * isolate), so a site needs no provisioning step and a lost alarm heals on the next visit.
 */
const TICK_MS = 60_000;
const runTasks = createScheduledHandler({ invalidateViaDefaultEntrypoint: true });
let clockArmed = false;

type ClockEnv = { SITE_CLOCK?: DurableObjectNamespace<SiteClock> };

export class SiteClock extends DurableObject {
	async arm(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
	}
	override async alarm(): Promise<void> {
		await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
		await (exports as unknown as { default: { tick(): Promise<void> } }).default.tick();
	}
}

export default class SiteWorker extends EmDashWorker {
	/** One run of EmDash's maintenance, awaited (called by the site's clock). */
	async tick(): Promise<void> {
		const pending: Promise<unknown>[] = [];
		const controller = { cron: "* * * * *", scheduledTime: Date.now(), noRetry() {} } as unknown as ScheduledController;
		runTasks(controller, this.env, { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
		await Promise.all(pending);
	}

	override async fetch(request: Request): Promise<Response> {
		const clock = (this.env as ClockEnv).SITE_CLOCK;
		if (!clockArmed && clock) {
			clockArmed = true;
			this.ctx.waitUntil(
				clock
					.get(clock.idFromName("clock"))
					.arm()
					.catch(() => {
						clockArmed = false;
					}),
			);
		}
		const { pathname } = new URL(request.url);
		// The dashboard's authenticated multipart storage calls for staged front assets: the
		// site's own MEDIA binding writes them, and no other caller may reach this route.
		if (pathname === "/wh-site-assets/multipart") {
			if (!(await isPlatformAdmin(request))) {
				return new Response(JSON.stringify({ error: "FORBIDDEN" }), {
					status: 403,
					headers: { "content-type": "application/json", "cache-control": "no-store" },
				});
			}
			const bucket = (this.env as unknown as { MEDIA?: Parameters<typeof handlePlatformAssets>[1] }).MEDIA;
			return handlePlatformAssets(request, bucket, pathname);
		}
		const setupWrite = (pathname === SETUP || pathname.startsWith(`${SETUP}/`)) && request.method !== "GET" && request.method !== "HEAD";
		if (setupWrite && !(await isPlatformAdmin(request))) {
			return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "This site is set up by weareheadless only." } }), {
				status: 403,
				headers: { "content-type": "application/json", "cache-control": "no-store" },
			});
		}
		const response = await super.fetch(request);
		// Public pages and the content manager are shown inside the app; the API is not a page.
		const page = !pathname.startsWith("/_emdash") || pathname.startsWith("/_emdash/admin") || pathname === "/wh-sso";
		if (!page || !(response.headers.get("content-type") ?? "").includes("text/html")) return response;
		// EmDash sends X-Frame-Options and frame-ancestors that refuse every frame; allow the app.
		const framed = new Response(response.body, response);
		framed.headers.delete("X-Frame-Options");
		const csp = framed.headers.get("Content-Security-Policy");
		const rest = csp ? csp.replace(/frame-ancestors[^;]*;?/i, "").trim().replace(/;$/, "") : "";
		framed.headers.set("Content-Security-Policy", `${rest ? `${rest}; ` : ""}frame-ancestors 'self' ${APP_ORIGIN}`);
		if (pathname.startsWith("/_emdash/admin")) {
			return new HTMLRewriter().on("head", { element: (head) => head.prepend(ADMIN_LOOK, { html: true }) }).transform(framed);
		}
		return framed;
	}
}

export { EmDashRoom, EmDashRoomSite, PluginBridge } from "@emdash-cms/cloudflare/worker";
