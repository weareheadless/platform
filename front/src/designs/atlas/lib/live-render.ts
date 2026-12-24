/**
 * Server- and client-shared markup for the Atlas "Live now" strip and phone summary.
 *
 * One pure renderer feeds SSR and the 5-minute client refresh, so EN/ES labels, badge
 * states, sources, attribution and relative fetch times never drift. Visitor copy never
 * carries internal diagnostics, credential or binding wording: only the published reading,
 * its state (live | stale | estimated), its source and the required credits.
 */
import type { AtlasLiveData, LiveLocale, LiveState, LiveTrafficCorridor } from "./live-types";
import { compassPoint, relativeTime, skyGlyph, skyLabel, skyLabelShort, stateLabel } from "./live-model";

export type LiveVariant = "desktop" | "phone";

function esc(value: unknown): string {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function numberText(value: number | null | undefined, locale: LiveLocale, digits = 0): string | null {
	if (value === null || value === undefined || !Number.isFinite(value)) return null;
	try {
		return new Intl.NumberFormat(locale === "es" ? "es-MX" : "en-US", {
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		}).format(value);
	} catch {
		return value.toFixed(digits);
	}
}

function clockUtc(iso: string | null | undefined): string | null {
	if (!iso) return null;
	const date = new Date(iso);
	if (!Number.isFinite(date.getTime())) return null;
	return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")} UTC`;
}

function badgeHtml(state: LiveState, locale: LiveLocale): string {
	return `<span class="live-badge" data-live-badge data-tone="${esc(state)}" data-state="${esc(state)}">${esc(stateLabel(state, locale))}</span>`;
}

function ageHtml(fetchedAt: string | null, locale: LiveLocale, nowMs: number): string {
	return `<span class="live-age" data-live-age data-fetched-at="${esc(fetchedAt ?? "")}">${esc(relativeTime(fetchedAt, locale, nowMs))}</span>`;
}

function valueOrDash(text: string | null, locale: LiveLocale): string {
	if (text !== null) return esc(text);
	return `<span class="live-empty">${locale === "es" ? "sin dato" : "no data"}</span>`;
}

function primaryCorridor(data: AtlasLiveData): LiveTrafficCorridor | null {
	return data.traffic.corridors.find((corridor) => corridor.id === data.traffic.primaryId) ?? data.traffic.corridors[0] ?? null;
}

function tempTile(data: AtlasLiveData, locale: LiveLocale): string {
	const t = numberText(data.weather.temperatureC, locale, 0);
	return t !== null ? `${t}°` : "—";
}

function waveTile(data: AtlasLiveData, locale: LiveLocale): string {
	const h = numberText(data.sea.waveHeightM, locale, 1);
	return h !== null ? `${h} m` : "—";
}

function periodText(data: AtlasLiveData, locale: LiveLocale): string | null {
	const s = numberText(data.sea.periodS, locale, 1);
	return s !== null ? `${s} s` : null;
}

function speedText(corridor: LiveTrafficCorridor | null, locale: LiveLocale): string {
	const speed = numberText(corridor?.currentSpeedKph ?? null, locale, 0);
	return speed !== null ? `${speed} km/h` : "—";
}

function freeFlowText(corridor: LiveTrafficCorridor | null, locale: LiveLocale): string | null {
	const free = numberText(corridor?.freeFlowSpeedKph ?? null, locale, 0);
	if (free === null) return null;
	return locale === "es" ? `libre ${free}` : `free flow ${free}`;
}

function trafficState(data: AtlasLiveData): LiveState {
	const primary = primaryCorridor(data);
	return primary?.state ?? data.traffic.state;
}

function overallState(data: AtlasLiveData): LiveState {
	const states = [data.weather.state, data.sea.state, data.sun.state, data.traffic.state];
	if (states.includes("estimated")) return "estimated";
	if (states.includes("stale")) return "stale";
	return "live";
}

interface Copy {
	title: string;
	titleAria: string;
	weather: string;
	waves: string;
	sun: string;
	traffic: string;
	showDetails: string;
	weatherDetail: {
		title: string;
		temperature: string;
		apparent: string;
		sky: string;
		humidity: string;
		wind: string;
		gusts: string;
		precipitation: string;
		cloud: string;
		visibility: string;
		observed: string;
	};
	wavesDetail: {
		title: string;
		height: string;
		period: string;
		direction: string;
		swell: string;
		water: string;
	};
	sunDetail: {
		title: string;
		sunrise: string;
		sunset: string;
		localTime: string;
		phase: string;
		phaseDay: string;
		phaseTwilight: string;
		phaseNight: string;
		elevation: string;
		azimuth: string;
	};
	trafficDetail: {
		title: string;
		current: string;
		freeFlow: string;
		share: string;
		confidence: string;
		closure: string;
		closed: string;
		open: string;
		corridors: string;
	};
	sourceWeather: string;
	sourceSea: string;
	sourceSolar: string;
	sourceTraffic: string;
	sourceModel: string;
	fetchedLabel: string;
	computedLabel: string;
	creditsWeather: string;
	creditsTraffic: (year: number) => string;
	unknown: string;
	summaryAria: (summary: string, state: string) => string;
}

function copyFor(locale: LiveLocale): Copy {
	const es = locale === "es";
	return {
		title: es ? "Ahora mismo" : "Live now",
		titleAria: es ? "Ahora mismo: clima, olas, sol y tráfico" : "Live now: weather, waves, sun and traffic",
		weather: es ? "Clima" : "Weather",
		waves: es ? "Olas" : "Waves",
		sun: es ? "Sol" : "Sun",
		traffic: "Av. Tulum",
		showDetails: es ? "Ver detalle" : "Show details",
		weatherDetail: {
			title: es ? "Clima" : "Weather",
			temperature: es ? "Temperatura" : "Temperature",
			apparent: es ? "Sensación" : "Feels like",
			sky: es ? "Cielo" : "Sky",
			humidity: es ? "Humedad" : "Humidity",
			wind: es ? "Viento" : "Wind",
			gusts: es ? "Racha" : "Gusts",
			precipitation: es ? "Precipitación" : "Precipitation",
			cloud: es ? "Nubosidad" : "Cloud cover",
			visibility: es ? "Visibilidad" : "Visibility",
			observed: es ? "Observado" : "Observed",
		},
		wavesDetail: {
			title: es ? "Olas" : "Waves",
			height: es ? "Altura de ola" : "Wave height",
			period: es ? "Periodo" : "Period",
			direction: es ? "Dirección" : "Direction",
			swell: es ? "Mar de fondo" : "Swell",
			water: es ? "Temp. del agua" : "Water temp.",
		},
		sunDetail: {
			title: es ? "Sol" : "Sun",
			sunrise: es ? "Amanecer" : "Sunrise",
			sunset: es ? "Atardecer" : "Sunset",
			localTime: es ? "Hora local" : "Local time",
			phase: es ? "Fase" : "Phase",
			phaseDay: es ? "día" : "day",
			phaseTwilight: es ? "crepúsculo" : "twilight",
			phaseNight: es ? "noche" : "night",
			elevation: es ? "Altura solar" : "Sun altitude",
			azimuth: es ? "Azimut" : "Azimuth",
		},
		trafficDetail: {
			title: es ? "Tráfico" : "Traffic",
			current: es ? "Velocidad" : "Current speed",
			freeFlow: es ? "Flujo libre" : "Free flow",
			share: es ? "Del flujo libre" : "Of free flow",
			confidence: es ? "Confianza" : "Confidence",
			closure: es ? "Cierre" : "Closure",
			closed: es ? "cerrado" : "closed",
			open: es ? "abierto" : "open",
			corridors: es ? "Corredores" : "Corridors",
		},
		sourceWeather: es ? "Previsión Open-Meteo" : "Open-Meteo forecast",
		sourceSea: es ? "Open-Meteo marino" : "Open-Meteo marine",
		sourceSolar: es ? "Cálculo solar" : "Solar calculation",
		sourceTraffic: "TomTom Flow",
		sourceModel: es ? "Modelo de tráfico" : "Traffic model",
		fetchedLabel: es ? "consultado" : "fetched",
		computedLabel: es ? "calculado" : "computed",
		creditsWeather: es ? "Clima y mar: Open-Meteo.com (CC BY 4.0)" : "Weather & sea: Open-Meteo.com (CC BY 4.0)",
		creditsTraffic: (year) => (es ? `Tráfico: © 1992–${year} TomTom. Todos los derechos reservados.` : `Traffic: © 1992–${year} TomTom. All rights reserved.`),
		unknown: es ? "sin dato" : "no data",
		summaryAria: (summary, state) => (es ? `${summary}. Estado: ${state}.` : `${summary}. State: ${state}.`),
	};
}

/** One-line phone sheet header summary: `29° · waves 1.4 m · Av. Tulum 22 km/h · live`. */
export function renderPhoneSummaryText(data: AtlasLiveData, locale: LiveLocale): string {
	const es = locale === "es";
	const temp = tempTile(data, locale);
	const wave = waveTile(data, locale);
	const primary = primaryCorridor(data);
	const speed = speedText(primary, locale);
	const state = stateLabel(overallState(data), locale);
	return `${temp} · ${es ? "olas" : "waves"} ${wave} · Av. Tulum ${speed} · ${state}`;
}

function tileAria(label: string, value: string, sub: string, state: string, locale: LiveLocale, showDetails: string): string {
	const es = locale === "es";
	const parts = [label, value, sub, state].filter((part) => Boolean(part)).join(es ? ", " : ", ");
	return `${parts}. ${showDetails}`;
}

function tileHtml(options: {
	key: "weather" | "waves" | "sun" | "traffic";
	label: string;
	value: string;
	sub: string;
	title?: string;
	state: LiveState;
	fetchedAt: string | null;
	locale: LiveLocale;
	nowMs: number;
	showDetails: string;
}): string {
	const { key, label, value, sub, title, state, fetchedAt, locale, nowMs, showDetails } = options;
	const aria = tileAria(label, value, sub, stateLabel(state, locale), locale, showDetails);
	return (
		`<button class="live-tile" type="button" data-live-tile="${key}" data-state="${esc(state)}" aria-expanded="false" aria-label="${esc(aria)}">` +
		`<span class="live-tile__label ca-mono">${esc(label)}</span>` +
		`<span class="live-tile__value ca-num">${esc(value)}</span>` +
		`<span class="live-tile__sub"${title ? ` title="${esc(title)}"` : ""}>${esc(sub)}</span>` +
		`<span class="live-tile__state">${badgeHtml(state, locale)}</span>` +
		ageHtml(fetchedAt, locale, nowMs) +
		`</button>`
	);
}

function kv(label: string, valueHtml: string): string {
	return `<div class="live-kv"><dt>${esc(label)}</dt><dd>${valueHtml}</dd></div>`;
}

function detailMeta(source: string, sourceKey: string, fetchedAt: string | null, locale: LiveLocale, nowMs: number, kind: "fetched" | "computed"): string {
	const copy = copyFor(locale);
	const age = relativeTime(fetchedAt, locale, nowMs);
	const verb = kind === "computed" ? copy.computedLabel : copy.fetchedLabel;
	return (
		`<p class="live-detail__meta ca-mono" data-live-source="${esc(sourceKey)}" data-fetched-at="${esc(fetchedAt ?? "")}">` +
		`<span class="live-detail__source">${esc(source)}</span>` +
		`<span aria-hidden="true">·</span>` +
		`<span class="live-detail__fetched-label">${esc(verb)}</span>` +
		`<span class="live-age" data-live-age data-fetched-at="${esc(fetchedAt ?? "")}">${esc(age)}</span>` +
		`</p>`
	);
}

function detailHeader(title: string, state: LiveState, locale: LiveLocale): string {
	return `<header class="live-detail__head"><h3>${esc(title)}</h3>${badgeHtml(state, locale)}</header>`;
}

function weatherDetail(data: AtlasLiveData, locale: LiveLocale, nowMs: number): string {
	const copy = copyFor(locale);
	const w = data.weather;
	const rows = [
		kv(copy.weatherDetail.temperature, valueOrDash(numberText(w.temperatureC, locale, 1) !== null ? `${numberText(w.temperatureC, locale, 1)} °C` : null, locale)),
		kv(copy.weatherDetail.apparent, valueOrDash(numberText(w.apparentC, locale, 1) !== null ? `${numberText(w.apparentC, locale, 1)} °C` : null, locale)),
		kv(copy.weatherDetail.sky, esc(skyLabel(w.weatherCode, locale))),
		kv(copy.weatherDetail.humidity, valueOrDash(numberText(w.humidityPct, locale, 0) !== null ? `${numberText(w.humidityPct, locale, 0)} %` : null, locale)),
		kv(
			copy.weatherDetail.wind,
			valueOrDash(
				w.windMs !== null
					? `${numberText(w.windMs, locale, 1)} m/s${w.windDirectionDeg !== null ? ` ${compassPoint(w.windDirectionDeg, locale) ?? ""}` : ""}`
					: null,
				locale,
			),
		),
		kv(copy.weatherDetail.gusts, valueOrDash(numberText(w.windGustMs, locale, 1) !== null ? `${numberText(w.windGustMs, locale, 1)} m/s` : null, locale)),
		kv(
			copy.weatherDetail.precipitation,
			valueOrDash(
				w.precipitationMm !== null
					? `${numberText(w.precipitationMm, locale, 2)} mm`
					: w.rainMm !== null
						? `${numberText(w.rainMm, locale, 2)} mm`
						: null,
				locale,
			),
		),
		kv(copy.weatherDetail.cloud, valueOrDash(numberText(w.cloudPct, locale, 0) !== null ? `${numberText(w.cloudPct, locale, 0)} %` : null, locale)),
		kv(copy.weatherDetail.visibility, valueOrDash(numberText(w.visibilityM, locale, 0) !== null ? `${numberText(w.visibilityM, locale, 0)} m` : null, locale)),
	];
	const observed = clockUtc(w.observedAt);
	const observedRow = observed ? kv(copy.weatherDetail.observed, esc(observed)) : "";
	return (
		`<section class="live-detail" data-live-detail="weather" data-state="${esc(w.state)}" hidden>` +
		detailHeader(copy.weatherDetail.title, w.state, locale) +
		`<dl class="live-detail__grid">${rows.join("")}${observedRow}</dl>` +
		detailMeta(copy.sourceWeather, "open-meteo-forecast", w.fetchedAt, locale, nowMs, "fetched") +
		`</section>`
	);
}

function wavesDetail(data: AtlasLiveData, locale: LiveLocale, nowMs: number): string {
	const copy = copyFor(locale);
	const sea = data.sea;
	const rows = [
		kv(copy.wavesDetail.height, valueOrDash(numberText(sea.waveHeightM, locale, 2) !== null ? `${numberText(sea.waveHeightM, locale, 2)} m` : null, locale)),
		kv(copy.wavesDetail.period, valueOrDash(numberText(sea.periodS, locale, 1) !== null ? `${numberText(sea.periodS, locale, 1)} s` : null, locale)),
		kv(
			copy.wavesDetail.direction,
			valueOrDash(
				sea.waveDirectionDeg !== null
					? `${numberText(sea.waveDirectionDeg, locale, 0)}°${compassPoint(sea.waveDirectionDeg, locale) ? ` ${compassPoint(sea.waveDirectionDeg, locale)}` : ""}`
					: null,
				locale,
			),
		),
		kv(copy.wavesDetail.swell, valueOrDash(numberText(sea.swellHeightM, locale, 2) !== null ? `${numberText(sea.swellHeightM, locale, 2)} m` : null, locale)),
		kv(copy.wavesDetail.water, valueOrDash(numberText(sea.seaSurfaceTemperatureC, locale, 1) !== null ? `${numberText(sea.seaSurfaceTemperatureC, locale, 1)} °C` : null, locale)),
	];
	return (
		`<section class="live-detail" data-live-detail="waves" data-state="${esc(sea.state)}" hidden>` +
		detailHeader(copy.wavesDetail.title, sea.state, locale) +
		`<dl class="live-detail__grid">${rows.join("")}</dl>` +
		detailMeta(copy.sourceSea, "open-meteo-marine", sea.fetchedAt, locale, nowMs, "fetched") +
		`</section>`
	);
}

function sunDetail(data: AtlasLiveData, locale: LiveLocale, nowMs: number): string {
	const copy = copyFor(locale);
	const sun = data.sun;
	const phase = sun.phase === "day" ? copy.sunDetail.phaseDay : sun.phase === "twilight" ? copy.sunDetail.phaseTwilight : copy.sunDetail.phaseNight;
	const rows = [
		kv(copy.sunDetail.sunrise, valueOrDash(sun.sunriseLocal, locale)),
		kv(copy.sunDetail.sunset, valueOrDash(sun.sunsetLocal, locale)),
		kv(copy.sunDetail.localTime, esc(`${sun.localTime} · ${sun.localDate}`)),
		kv(copy.sunDetail.phase, esc(phase)),
		kv(copy.sunDetail.elevation, esc(`${numberText(sun.elevationDeg, locale, 1) ?? "—"}°`)),
		kv(copy.sunDetail.azimuth, esc(`${numberText(sun.azimuthDeg, locale, 0) ?? "—"}°`)),
	];
	return (
		`<section class="live-detail" data-live-detail="sun" data-state="${esc(sun.state)}" hidden>` +
		detailHeader(copy.sunDetail.title, sun.state, locale) +
		`<dl class="live-detail__grid">${rows.join("")}</dl>` +
		detailMeta(copy.sourceSolar, "solar", sun.fetchedAt, locale, nowMs, "computed") +
		`</section>`
	);
}

function corridorRow(corridor: LiveTrafficCorridor, locale: LiveLocale): string {
	const es = locale === "es";
	const name = es ? corridor.nameEs : corridor.nameEn;
	const speed = numberText(corridor.currentSpeedKph, locale, 0);
	const free = numberText(corridor.freeFlowSpeedKph, locale, 0);
	const speeds = speed !== null && free !== null ? `${speed} / ${free} km/h` : speed !== null ? `${speed} km/h` : copyNone(locale);
	return (
		`<li class="live-corridor-row" data-corridor-id="${esc(corridor.id)}" data-state="${esc(corridor.state)}">` +
		`<span class="live-corridor-row__name">${esc(name)}</span>` +
		`<span class="live-corridor-row__speed ca-num">${esc(speeds)}</span>` +
		badgeHtml(corridor.state, locale) +
		`</li>`
	);
}

function copyNone(locale: LiveLocale): string {
	return locale === "es" ? "sin dato" : "no data";
}

function trafficDetail(data: AtlasLiveData, locale: LiveLocale, nowMs: number): string {
	const copy = copyFor(locale);
	const tr = data.traffic;
	const primary = primaryCorridor(data);
	const state = primary?.state ?? tr.state;
	const speed = numberText(primary?.currentSpeedKph ?? null, locale, 0);
	const free = numberText(primary?.freeFlowSpeedKph ?? null, locale, 0);
	const ratio = primary?.ratio ?? (primary?.currentSpeedKph != null && primary?.freeFlowSpeedKph ? primary.currentSpeedKph / primary.freeFlowSpeedKph : null);
	const share = ratio !== null && Number.isFinite(ratio) ? `${numberText(ratio * 100, locale, 0)} %` : null;
	const confidence = primary?.confidence !== null && primary?.confidence !== undefined ? `${numberText(primary.confidence * 100, locale, 0)} %` : null;
	const rows = [
		kv(copy.trafficDetail.current, valueOrDash(speed !== null ? `${speed} km/h` : null, locale)),
		kv(copy.trafficDetail.freeFlow, valueOrDash(free !== null ? `${free} km/h` : null, locale)),
		kv(copy.trafficDetail.share, valueOrDash(share, locale)),
		kv(copy.trafficDetail.confidence, valueOrDash(confidence, locale)),
		kv(copy.trafficDetail.closure, esc(primary?.roadClosure === true ? copy.trafficDetail.closed : primary?.roadClosure === false ? copy.trafficDetail.open : copy.unknown)),
	];
	const source = tr.source === "tomtom" ? copy.sourceTraffic : copy.sourceModel;
	const sourceKey = tr.source === "tomtom" ? "tomtom-flow" : "traffic-model";
	const corridors = tr.corridors.map((corridor) => corridorRow(corridor, locale)).join("");
	return (
		`<section class="live-detail" data-live-detail="traffic" data-state="${esc(state)}" hidden>` +
		detailHeader(copy.trafficDetail.title, state, locale) +
		`<dl class="live-detail__grid">${rows.join("")}</dl>` +
		`<p class="live-detail__subhead ca-mono">${esc(copy.trafficDetail.corridors)}</p>` +
		`<ul class="live-corridors" role="list">${corridors}</ul>` +
		detailMeta(source, sourceKey, primary?.fetchedAt ?? tr.fetchedAt, locale, nowMs, tr.source === "model" ? "computed" : "fetched") +
		`</section>`
	);
}

function creditsHtml(data: AtlasLiveData, locale: LiveLocale): string {
	const copy = copyFor(locale);
	const year = data.credits.year;
	return (
		`<div class="live-credits ca-mono">` +
		`<span class="live-credit" data-live-credit="open-meteo"><a href="${esc(data.credits.openMeteoUrl)}" target="_blank" rel="noopener noreferrer">${esc(copy.creditsWeather)}</a></span>` +
		`<span class="live-credit" data-live-credit="traffic"><a href="${esc(data.credits.tomtomUrl)}" target="_blank" rel="noopener noreferrer">${esc(copy.creditsTraffic(year))}</a></span>` +
		`</div>`
	);
}

export function renderLivePanelHtml(
	data: AtlasLiveData,
	locale: LiveLocale,
	variant: LiveVariant = "desktop",
	nowMs: number = Date.now(),
): string {
	const es = locale === "es";
	const copy = copyFor(locale);
	const w = data.weather;
	const sea = data.sea;
	const sun = data.sun;
	const primary = primaryCorridor(data);
	const sunValue = sun.sunriseLocal || sun.sunsetLocal ? `↑ ${sun.sunriseLocal ?? "—"}` : "—";
	const sunSub = sun.sunsetLocal ? `↓ ${sun.sunsetLocal}` : "—";
	const wavePeriod = periodText(data, locale);
	const trafficFree = freeFlowText(primary, locale);
	const summary = renderPhoneSummaryText(data, locale);
	const state = trafficState(data);
	const overall = overallState(data);

	const tiles =
		tileHtml({
			key: "weather",
			label: copy.weather,
			value: tempTile(data, locale),
			sub: skyLabelShort(w.weatherCode, locale),
			title: skyLabel(w.weatherCode, locale),
			state: w.state,
			fetchedAt: w.fetchedAt,
			locale,
			nowMs,
			showDetails: copy.showDetails,
		}) +
		tileHtml({
			key: "waves",
			label: copy.waves,
			value: waveTile(data, locale),
			sub: wavePeriod ?? copy.unknown,
			state: sea.state,
			fetchedAt: sea.fetchedAt,
			locale,
			nowMs,
			showDetails: copy.showDetails,
		}) +
		tileHtml({
			key: "sun",
			label: copy.sun,
			value: sunValue,
			sub: sunSub,
			state: sun.state,
			fetchedAt: sun.fetchedAt,
			locale,
			nowMs,
			showDetails: copy.showDetails,
		}) +
		tileHtml({
			key: "traffic",
			label: copy.traffic,
			value: speedText(primary, locale),
			sub: trafficFree ?? copy.unknown,
			state,
			fetchedAt: primary?.fetchedAt ?? data.traffic.fetchedAt,
			locale,
			nowMs,
			showDetails: copy.showDetails,
		});

	return (
		`<div class="live-now live-now--${esc(variant)}" data-live-panel-root data-variant="${esc(variant)}" data-locale="${esc(locale)}" data-live-state="${esc(state)}" data-live-overall="${esc(overall)}" role="region" aria-label="${esc(copy.titleAria)}">` +
		`<div class="live-now__head"><h2 class="live-now__title ca-mono">${esc(copy.title)}</h2></div>` +
		`<div class="live-now__tiles" role="group" aria-label="${esc(copy.titleAria)}">${tiles}</div>` +
		`<div class="live-now__details" data-live-details hidden>` +
		weatherDetail(data, locale, nowMs) +
		wavesDetail(data, locale, nowMs) +
		sunDetail(data, locale, nowMs) +
		trafficDetail(data, locale, nowMs) +
		creditsHtml(data, locale) +
		`</div>` +
		`</div>`
	);
}

/** Expose on the hidden root for the client ticker/screen readers without changing visible copy. */
export function renderLivePhoneSummaryAria(data: AtlasLiveData, locale: LiveLocale): string {
	return copyFor(locale).summaryAria(renderPhoneSummaryText(data, locale), stateLabel(overallState(data), locale));
}
