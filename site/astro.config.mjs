import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import icon from "astro-iconset";
import { defineConfig, fontProviders } from "astro/config";
import emdash from "emdash/astro";
import { Features } from "lightningcss";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { platformAuth } from "./src/auth/config.ts";

// Each design (src/designs/<id>/design.json) brings its own fonts.
const designsDir = fileURLToPath(new URL("./src/designs/", import.meta.url));
const designFonts = readdirSync(designsDir, { withFileTypes: true })
	.filter((d) => d.isDirectory() && existsSync(`${designsDir}${d.name}/design.json`))
	.flatMap((d) => JSON.parse(readFileSync(`${designsDir}${d.name}/design.json`, "utf8")).fonts ?? [])
	.map((font) => ({ provider: fontProviders.google(), fallbacks: ["sans-serif"], ...font }));
const baseFonts = [
		{ provider: fontProviders.google(), name: "Inter", cssVariable: "--font-inter", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Instrument Serif", cssVariable: "--font-instrument", weights: [400], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "DM Sans", cssVariable: "--font-dm-sans", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Space Grotesk", cssVariable: "--font-space-grotesk", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Fraunces", cssVariable: "--font-fraunces", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "Playfair Display", cssVariable: "--font-playfair", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
];

export default defineConfig({
	output: "server",
	// The template's CSS is small (~13 KB): inline it so it never blocks the first paint (PageSpeed).
	build: { inlineStylesheets: "always" },
	adapter: cloudflare(),
	// Sessions live in the site's own R2 bucket, so a site needs no KV namespace:
	// one database and one bucket per site, nothing else.
	session: {
		driver: {
			entrypoint: fileURLToPath(new URL("./src/session-driver.ts", import.meta.url)),
			config: { binding: "MEDIA", base: "_sessions" },
		},
	},
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	vite: {
		css: {
			// Keep light-dark() native so the footer theme switcher works in
			// production. For older browsers, Lightning CSS otherwise rewrites
			// it into variables that follow only prefers-color-scheme, which the
			// :root.light / :root.dark color-scheme rules in Base.astro can't
			// reach. Browsers without light-dark() get the light fallback in
			// tokens.css.
			lightningcss: { exclude: Features.LightDark },
		},
		ssr: {
			optimizeDeps: {
				// Pre-bundle so it isn't discovered mid-render, which would trigger
				// a Vite dep re-optimization and break in-flight worker imports
				// under the Cloudflare dev runner (workerd).
				include: ["astro-iconset/components"],
			},
		},
	},
	integrations: [
		react(),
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
		emdash({
			database: d1({ binding: "DB", session: "auto", coalesce: true }),
			storage: r2({ binding: "MEDIA" }),
			// Sign-in comes from app.weareheadless.com; see src/auth/weareheadless.ts.
			auth: {
				type: "weareheadless",
				entrypoint: fileURLToPath(new URL("./src/auth/weareheadless.ts", import.meta.url)),
				config: platformAuth,
			},
			// The content manager only: pages, posts, media, categories. Design, code, menus and the
			// rest belong to the webmaster chat in app.weareheadless.com.
			admin: {
				siteName: "weareheadless",
				logo: "/wh-mark.svg",
				favicon: "/wh-mark.svg",
				footerLabel: false,
				hiddenNavItems: ["calendar", "comments", "menus", "redirects", "widgets", "sections", "bylines", "import"],
			},
			// Unsplash photos are shown from Unsplash (its API rules); see src/media/unsplash.ts.
			mediaProviders: [
				{
					id: "unsplash",
					name: "Unsplash",
					entrypoint: fileURLToPath(new URL("./src/media/unsplash.ts", import.meta.url)),
					capabilities: { browse: false, search: false, upload: false, delete: false },
					config: {},
				},
			],
		}),
	],
	// Only these faces exist; a theme chooses a pairing of them (src/utils/theme.ts).
	fonts: [...baseFonts, ...designFonts].filter((font, index, all) => all.findIndex((other) => other.cssVariable === font.cssVariable) === index),
	devToolbar: { enabled: false },
});
