import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { fileURLToPath } from "node:url";

import { platformAuth } from "./src/auth/config.ts";

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	// Content can exist per locale (EmDash stores one row per locale). English is the
	// default and stays unprefixed, so every existing page, slug and id is unchanged;
	// Spanish lives under /es and falls back to English where no translation exists.
	// See docs/CONTENT-V2.md.
	i18n: {
		defaultLocale: "en",
		locales: ["en", "es"],
		routing: { prefixDefaultLocale: false },
		fallback: { es: "en" },
	},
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
	integrations: [
		react(),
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
	devToolbar: { enabled: false },
});
