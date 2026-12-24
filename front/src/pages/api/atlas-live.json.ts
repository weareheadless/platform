/**
 * Public live-data endpoint for the Atlas "Live now" strip and the V4 vehicle layer.
 *
 * Traffic arrives through the platform `INTEGRATIONS` service binding; this site owns no
 * upstream traffic credential. The response carries only published readings, states
 * (live | stale | estimated), sources and credits. Calls are cached in the server isolate
 * for the TTL in config/live-data.json.
 */
import type { APIRoute } from "astro";
import { getAtlasLiveData } from "../../designs/atlas/lib/live-data";

export const prerender = false;

export const GET: APIRoute = async () => {
	const data = await getAtlasLiveData();
	return new Response(JSON.stringify(data), {
		status: 200,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "public, max-age=60, stale-while-revalidate=240",
		},
	});
};
