/**
 * Live corridor traffic transform for the Atlas V4 world runtime.
 *
 * The base city-realism land-traffic layer already ships the live corridor engine
 * (`setTraffic` / `trafficInfo` and a window `atlas:live-data` listener). This transform
 * wires that engine to the runtime API: the initial compact WorldTrafficSignal option is
 * passed into the layer and `setTraffic` / `traffic` are exposed on the runtime handle.
 * Only corridors in state `live` drive vehicle density and speed; stale, estimated or
 * missing signals keep the exact simulated behaviour with neutral factors (1, 1).
 */

function fail(message) {
	throw new Error(`[atlas-world-v4] live-traffic patch failed: ${message}`);
}

function replaceOnce(text, needle, replacement, label) {
	const first = text.indexOf(needle);
	if (first < 0) fail(`patch point missing: ${label}`);
	if (text.indexOf(needle, first + 1) >= 0) fail(`patch point not unique: ${label}`);
	return text.slice(0, first) + replacement + text.slice(first + needle.length);
}

export function transformCityRuntimeLiveTraffic(src) {
	let out = src;
	out = replaceOnce(
		out,
		'\t\t\t\tconst land = createLandTrafficLayer({ THREE, scene });',
		'\t\t\t\tconst land = createLandTrafficLayer({ THREE, scene, traffic: state.liveTraffic !== undefined ? state.liveTraffic : (env && env.traffic ? env.traffic : null) });',
		"land layer traffic option",
	);
	out = replaceOnce(
		out,
		'\t\tconditions() { return state.world.conditions || { applied: false, observedAt: null, attribution: null, values: null }; },\n',
		'\t\tconditions() { return state.world.conditions || { applied: false, observedAt: null, attribution: null, values: null }; },\n' +
			'\t\ttraffic() { const l = state.layers && state.layers.land; const s = l && typeof l.stats === "function" ? l.stats() : null; const info = l && typeof l.trafficInfo === "function" ? l.trafficInfo() : { mode: "simulated", state: "simulated", fetchedAt: null, matchedRoutes: 0, corridors: [] }; return { ...info, active: s ? s.active : 0, visible: s ? s.visible : 0 }; },\n' +
			'\t\tsetTraffic(signals) { state.liveTraffic = signals || null; const l = state.layers && state.layers.land; if (l && typeof l.setTraffic === "function") { const r = l.setTraffic(state.liveTraffic); requestRender(); return r; } return { mode: "simulated", state: "simulated", fetchedAt: null, matchedRoutes: 0, corridors: [], reason: "land-not-ready" }; },\n',
		"runtime traffic api",
	);
	return out;
}
