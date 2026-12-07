/**
 * `astro dev` with the Atlas design previewed against a deployed site's content.
 *
 *   WH_DEV_SITE=https://<site> WH_DEV_TOKEN=/path/to/token \
 *     npx astro dev --config scripts/atlas-dev/atlas.dev.config.mjs
 *
 * This config is never used by a build: the shipped `astro.config.mjs` has no dev shim in it.
 */
import { fileURLToPath } from "node:url";
import base from "../../astro.config.mjs";
import { atlasDev } from "./plugin.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));

const site = process.env.WH_DEV_SITE;
const tokenFile = process.env.WH_DEV_TOKEN;
if (!site || !tokenFile) throw new Error("WH_DEV_SITE and WH_DEV_TOKEN are required");

export default {
	...base,
	vite: {
		...(base.vite ?? {}),
		plugins: [
			...(base.vite?.plugins ?? []),
			atlasDev({
				site,
				tokenFile,
				assetsDir: process.env.WH_DEV_ASSETS ?? `${repo}/.map-assets`,
				packFile: `${here}../../src/designs/atlas/pack.json`,
				poiDir: process.env.WH_DEV_POI ?? `${repo}/.map-assets/poi`,
			}),
		],
	},
};
