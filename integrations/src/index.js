import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

import { SCHEMA, flowTraffic } from "./traffic-flow.js";

/**
 * The platform integrations Worker. It has no public URL: every hosted site reaches it through the
 * `INTEGRATIONS` service binding, and one integration credential, cache and daily cap serve all sites.
 */
export default class Integrations extends WorkerEntrypoint {
	async fetch() {
		return new Response("Not found", {
			status: 404,
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	}

	/** TomTom Traffic Flow for 1..MAX_POINTS locations, through the one global Durable Object. */
	async trafficFlow(input) {
		const stub = this.env.TRAFFIC.get(this.env.TRAFFIC.idFromName("global"));
		return stub.trafficFlow(input);
	}
}

/** One global cache and one global daily call count for TomTom Traffic Flow, in SQLite storage. */
export class TrafficFlow extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
	}

	async trafficFlow(input) {
		return flowTraffic({
			points: input?.points,
			sql: this.ctx.storage.sql,
			fetch: (url, init) => fetch(url, init),
			now: Date.now(),
			apiKey: this.env.TOMTOM_API_KEY,
			warn: (message) => console.warn(message),
		});
	}
}
