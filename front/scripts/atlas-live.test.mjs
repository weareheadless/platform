#!/usr/bin/env node
/**
 * Live-data behaviour tests for the Atlas "Live now" strip.
 *
 *   cd front && node --test scripts/atlas-live.test.mjs
 *
 * The TypeScript server module is bundled with the repo's esbuild for the test only, with
 * fake Open-Meteo fetch and fake platform binding injection. No credential is read or used.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const bundle = await build({
	entryPoints: [new URL("src/designs/atlas/lib/live-data.ts", root).pathname],
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node22",
	write: false,
	loader: { ".json": "json" },
	external: ["cloudflare:workers"],
	logLevel: "silent",
});
const code = bundle.outputFiles[0].text;
const liveData = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const renderBundle = await build({
	entryPoints: [new URL("src/designs/atlas/lib/live-render.ts", root).pathname],
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node22",
	write: false,
	loader: { ".json": "json" },
	logLevel: "silent",
});
const liveRender = await import(`data:text/javascript;base64,${Buffer.from(renderBundle.outputFiles[0].text).toString("base64")}`);

const config = JSON.parse(readFileSync(new URL("src/designs/atlas/config/live-data.json", root), "utf8"));
const T0 = new Date("2026-12-24T16:00:00.000Z");
const TTL = config.cache.weatherTtlMs;

const weatherJson = {
	current: {
		time: "2026-12-24T16:00",
		temperature_2m: 29.2,
		apparent_temperature: 32.1,
		relative_humidity_2m: 74,
		cloud_cover: 25,
		precipitation: 0,
		rain: 0,
		wind_speed_10m: 4.2,
		wind_direction_10m: 110,
		wind_gusts_10m: 6.5,
		is_day: 1,
		weather_code: 1,
		visibility: 18000,
	},
};
const marineJson = {
	current: {
		time: "2026-12-24T16:00",
		wave_height: 1.4,
		wave_period: 8.2,
		wave_direction: 95,
		swell_wave_height: 1.1,
		sea_surface_temperature: 27.6,
	},
};

function mockFetch(state) {
	return async (url) => {
		if (state.failWeather && String(url).includes("forecast")) throw new Error("weather upstream error");
		if (state.failSea && String(url).includes("marine")) throw new Error("marine upstream error");
		const body = String(url).includes("marine") ? marineJson : weatherJson;
		return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	};
}

function liveResponse(overrides = {}) {
	return {
		source: "TomTom Flow",
		attributionUrl: "https://www.tomtom.com/legal/copyrights/",
		points: config.corridors.map((corridor, index) => ({
			lat: corridor.point.lat,
			lon: corridor.point.lon,
			state: "live",
			fetchedAt: "2026-12-24T15:58:00.000Z",
			reason: null,
			currentSpeedKph: index === 0 ? 22 : 30,
			freeFlowSpeedKph: index === 0 ? 40 : 45,
			confidence: 0.8,
			roadClosure: false,
			frc: "FRC2",
			...overrides,
		})),
	};
}

function liveEnv(response = liveResponse()) {
	let calls = 0;
	return {
		env: { INTEGRATIONS: { trafficFlow: async (input) => { calls += 1; assert.equal(input.points.length, config.corridors.length); return response; } } },
		calls: () => calls,
	};
}

function assertNoInternalText(value) {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	assert.doesNotMatch(text, /TOMTOM_API_KEY|INTEGRATIONS|binding|credential|api\.tomtom\.com|upstream|secret|flowSegmentData/i);
	assert.doesNotMatch(text, /\bTOMTOM\b/);
	assert.doesNotMatch(text, /upstream|secret|flowSegmentData/i);
}

describe("Atlas live data", () => {
	it("binding present: traffic, weather and waves are live and the summary uses Av. Tulum speed", async () => {
		const env = liveEnv();
		const service = liveData.createLiveDataService({ env: env.env, fetch: mockFetch({}), now: () => T0 });
		const data = await service.getLiveData(T0);
		assert.equal(data.schema, "atlas-live-data/1");
		assert.equal(data.weather.state, "live");
		assert.equal(data.sea.state, "live");
		assert.equal(data.sun.state, "live");
		assert.equal(data.traffic.state, "live");
		assert.equal(data.traffic.source, "tomtom");
		const primary = data.traffic.corridors.find((c) => c.id === config.primaryTrafficId);
		assert.equal(primary.state, "live");
		assert.equal(primary.currentSpeedKph, 22);
		assert.equal(primary.freeFlowSpeedKph, 40);
		assert.ok(primary.speedFactor < 1);
		assert.ok(primary.densityFactor > 1);
		assert.equal(env.calls(), 1);
		assert.equal(
			liveRender.renderPhoneSummaryText(data, "en"),
			"29° · waves 1.4 m · Av. Tulum 22 km/h · live",
		);
		assert.equal(
			liveRender.renderPhoneSummaryText(data, "es"),
			"29° · olas 1.4 m · Av. Tulum 22 km/h · en vivo",
		);
		const html = liveRender.renderLivePanelHtml(data, "en", "desktop", T0.getTime());
		assert.match(html, /data-live-tile="weather"/);
		assert.match(html, /data-live-tile="waves"/);
		assert.match(html, /data-live-tile="sun"/);
		assert.match(html, /data-live-tile="traffic"/);
		assert.match(html, /Open-Meteo\.com \(CC BY 4\.0\)/);
		assert.match(html, /TomTom\. All rights reserved/);
		assert.match(html, /22 km\/h/);
		assert.match(html, /free flow 40/);
		assertNoInternalText(data);
		assertNoInternalText(html);
	});

	it("binding missing: traffic is estimated from the model and no internal text is shown", async () => {
		const service = liveData.createLiveDataService({ env: {}, fetch: mockFetch({}), now: () => T0 });
		const data = await service.getLiveData(T0);
		assert.equal(data.traffic.state, "estimated");
		assert.equal(data.traffic.source, "model");
		const primary = data.traffic.corridors.find((c) => c.id === config.primaryTrafficId);
		assert.equal(primary.state, "estimated");
		assert.equal(primary.currentSpeedKph, 40);
		assert.equal(primary.freeFlowSpeedKph, 40);
		assert.equal(primary.densityFactor, 1);
		const htmlEn = liveRender.renderLivePanelHtml(data, "en", "desktop", T0.getTime());
		const htmlEs = liveRender.renderLivePanelHtml(data, "es", "phone", T0.getTime());
		assert.match(htmlEn, /data-live-tile="traffic" data-state="estimated"/);
		assert.match(htmlEn, />estimated</);
		assert.match(htmlEs, />estimado</);
		assert.match(liveRender.renderPhoneSummaryText(data, "en"), /estimated$/);
		assert.match(liveRender.renderPhoneSummaryText(data, "es"), /estimado$/);
		assertNoInternalText(data);
		assertNoInternalText(htmlEn);
		assertNoInternalText(htmlEs);
	});

	it("binding error: traffic stays estimated and the thrown text never reaches payload or markup", async () => {
		const thrown = "TOMTOM_API_KEY missing for INTEGRATIONS binding (upstream failed)";
		const env = { env: { INTEGRATIONS: { trafficFlow: async () => { throw new Error(thrown); } } } };
		const service = liveData.createLiveDataService({ env: env.env, fetch: mockFetch({}), now: () => T0 });
		const data = await service.getLiveData(T0);
		assert.equal(data.traffic.state, "estimated");
		assert.equal(data.traffic.source, "model");
		assert.ok(data.traffic.corridors.every((c) => c.state === "estimated"));
		const htmlEn = liveRender.renderLivePanelHtml(data, "en", "desktop", T0.getTime());
		const htmlEs = liveRender.renderLivePanelHtml(data, "es", "desktop", T0.getTime());
		for (const text of [JSON.stringify(data), htmlEn, htmlEs]) {
			assert.doesNotMatch(text, /TOMTOM_API_KEY|INTEGRATIONS|binding|upstream failed/i);
			assertNoInternalText(text);
		}
	});

	it("stale after TTL: cached readings survive failed refreshes as stale with their original fetch time", async () => {
		const state = { failWeather: false, failSea: false, failTraffic: false };
		let calls = 0;
		const env = {
			env: {
				INTEGRATIONS: {
					trafficFlow: async () => {
						calls += 1;
						if (state.failTraffic) throw new Error("TOMTOM_API_KEY binding failed");
						return liveResponse();
					},
				},
			},
		};
		const service = liveData.createLiveDataService({ env: env.env, fetch: mockFetch(state), now: () => T0 });
		const first = await service.getLiveData(T0);
		assert.equal(first.traffic.state, "live");
		assert.equal(first.weather.state, "live");
		assert.equal(first.traffic.fetchedAt, "2026-12-24T15:58:00.000Z");

		state.failWeather = true;
		state.failSea = true;
		state.failTraffic = true;
		const later = new Date(T0.getTime() + TTL + 1000);
		const second = await service.getLiveData(later);
		assert.equal(second.weather.state, "stale");
		assert.equal(second.weather.fetchedAt, T0.toISOString());
		assert.equal(second.weather.temperatureC, 29.2);
		assert.equal(second.sea.state, "stale");
		assert.equal(second.sea.waveHeightM, 1.4);
		assert.equal(second.traffic.state, "stale");
		assert.equal(second.traffic.fetchedAt, "2026-12-24T15:58:00.000Z");
		assert.ok(second.traffic.corridors.every((c) => c.state === "stale"));
		assert.ok(second.traffic.corridors.every((c) => c.densityFactor === 1 && c.speedFactor === 1));
		assert.equal(calls, 2);
		assert.match(liveRender.renderLivePanelHtml(second, "en", "desktop", later.getTime()), />stale</);
		assertNoInternalText(second);
	});

	it("stale platform points and road closures are surfaced without inventing live speed changes", async () => {
		const staleResponse = liveResponse({ state: "stale", fetchedAt: "2026-12-24T15:50:00.000Z" });
		const env = liveEnv(staleResponse);
		const service = liveData.createLiveDataService({ env: env.env, fetch: mockFetch({}), now: () => T0 });
		const data = await service.getLiveData(T0);
		assert.equal(data.traffic.state, "stale");
		assert.ok(data.traffic.corridors.every((c) => c.state === "stale"));
		assert.ok(data.traffic.corridors.every((c) => c.densityFactor === 1 && c.speedFactor === 1));

		const closure = liveEnv(liveResponse({ roadClosure: true, currentSpeedKph: 0, freeFlowSpeedKph: 40 }));
		const service2 = liveData.createLiveDataService({ env: closure.env, fetch: mockFetch({}), now: () => T0 });
		const closed = await service2.getLiveData(T0);
		const primary = closed.traffic.corridors.find((c) => c.id === config.primaryTrafficId);
		assert.equal(primary.roadClosure, true);
		assert.equal(primary.ratio, 0);
		assert.ok(primary.densityFactor > 1);
		assertNoInternalText(closed);
	});

	it("site source contains no direct traffic credential reads or upstream traffic URL", () => {
		const server = readFileSync(new URL("src/designs/atlas/lib/live-data.ts", root), "utf8");
		const configText = readFileSync(new URL("src/designs/atlas/config/live-data.json", root), "utf8");
		assert.doesNotMatch(server, /TOMTOM_API_KEY|api\.tomtom\.com|flowSegmentData/);
		assert.doesNotMatch(configText, /TOMTOM_API_KEY|api\.tomtom\.com|flowSegmentData/);
		assert.match(server, /INTEGRATIONS/);
	});
});
