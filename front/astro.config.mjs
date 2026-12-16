import cloudflare from "@astrojs/cloudflare";
import icon from "astro-iconset";
import { defineConfig, fontProviders } from "astro/config";
import { Features } from "lightningcss";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const kit = (file) => fileURLToPath(new URL(`./src/kit/${file}`, import.meta.url));
// P07a: repo-local Three.js pin for the default-off B preview adapter only. Resolved by alias
// instead of npm install because front/node_modules is a shared symlink and the default route
// must never request it.
const threeB = fileURLToPath(new URL("./vendor/three-0.180.0/build/three.module.min.js", import.meta.url));

// Each design (src/designs/<id>/design.json) brings its own fonts. A font entry is a Google
// font by default; one that names "provider": "local" ships its own files in the design
// folder (variants[].src[].url is a path relative to front/) and Astro serves them hashed
// from _front, so a design is never dependent on a CDN.
const designsDir = fileURLToPath(new URL("./src/designs/", import.meta.url));
const designFonts = readdirSync(designsDir, { withFileTypes: true })
	.filter((d) => d.isDirectory() && existsSync(`${designsDir}${d.name}/design.json`))
	.flatMap((d) => JSON.parse(readFileSync(`${designsDir}${d.name}/design.json`, "utf8")).fonts ?? [])
	.map((font) => {
		const { provider, ...rest } = font;
		const resolved = provider === "local" ? fontProviders.local() : fontProviders.google();
		return { provider: resolved, fallbacks: ["sans-serif"], ...rest };
	});
const baseFonts = [
		{ provider: fontProviders.google(), name: "Inter", cssVariable: "--font-inter", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Instrument Serif", cssVariable: "--font-instrument", weights: [400], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "DM Sans", cssVariable: "--font-dm-sans", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Space Grotesk", cssVariable: "--font-space-grotesk", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Fraunces", cssVariable: "--font-fraunces", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "Playfair Display", cssVariable: "--font-playfair", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
];

/**
 * The public site: the owner's pages. Built once per front version and never rebuilt by an
 * engine release. It reads content only through the engine's content contract: "emdash" and
 * "emdash/ui" resolve to the front's own kit (src/kit), not to EmDash.
 */
export default defineConfig({
	output: "server",
	adapter: cloudflare({ imageService: "passthrough" }),
	build: { assets: "_front", inlineStylesheets: "always" },
	image: { layout: "constrained", responsiveStyles: true },
	vite: {
		define: { "import.meta.env.ATLAS_PREVIEW": JSON.stringify(process.env.ATLAS_PREVIEW === "1") },
		plugins: [{
			name: "atlas-world-release-paths",
			apply: "build",
			enforce: "pre",
			transform(code, id) {
				if (!/\/atlas\/lib\/(skysea-assets\.mjs|world\/kit-manifest\.ts)$/.test(id)) return;
				return code.replaceAll('"/atlas-world/', '"/_front/atlas-world/');
			},
		}],
		resolve: {
			alias: [
				{ find: /^emdash$/, replacement: kit("emdash.ts") },
				{ find: /^emdash\/ui$/, replacement: kit("ui.ts") },
				{ find: /^emdash\/page$/, replacement: kit("page.ts") },
				// Content contract v2 (locale-aware, filtered reads). A design imports this
				// explicitly; the "emdash" above stays on v1, so nothing changes for a page
				// that does not ask for it.
				{ find: /^emdash\/content-v2$/, replacement: kit("content-v2.ts") },
				{ find: /^three$/, replacement: threeB },
			],
		},
		css: { lightningcss: { exclude: Features.LightDark } },
		ssr: { optimizeDeps: { include: ["astro-iconset/components"] } },
	},
	integrations: [
		{
			name: "atlas-world-release-assets",
			hooks: {
				"astro:build:done": ({ dir }) => {
					// The release store only ships /_front/. Keep the immutable kit hash in its URL.
					cpSync(new URL("./public/atlas-world/", import.meta.url), new URL("_front/atlas-world/", dir), { recursive: true });
				},
			},
		},
		icon({
			// Only ship the Phosphor icons actually referenced in templates,
			// not the full @iconify-json/ph set (which adds megabytes to the
			// deployed worker bundle).
			include: {
				ph: [
					"arrow-right",
					"bell-simple",
					"buildings",
					"chart-bar",
					"chat-circle",
					"check",
					"check-circle",
					"clock",
					"cloud",
					"code",
					"currency-dollar",
					"envelope",
					"file-text",
					"gauge",
					"globe",
					"heart",
					"leaf",
					"lifebuoy",
					"lightning",
					"list",
					"lock",
					"map-pin",
					"pause",
					"phone",
					"play",
					"plug",
					"plus",
					"shield-check",
					"sparkle",
					"star",
					"sun",
					"thermometer-simple",
					"trend-up",
					"users-three",
					"x",
				],
			},
		}),
	],
	// A design may override a shared family (its display strategy, weights), so design fonts come first.
	fonts: [...designFonts, ...baseFonts].filter((font, index, all) => all.findIndex((other) => other.cssVariable === font.cssVariable) === index),
	devToolbar: { enabled: false },
});
