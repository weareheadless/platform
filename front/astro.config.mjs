import cloudflare from "@astrojs/cloudflare";
import icon from "astro-iconset";
import { defineConfig, fontProviders } from "astro/config";
import { Features } from "lightningcss";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import devContent from "./src/kit/dev-content.ts";

const kit = (file) => fileURLToPath(new URL(`./src/kit/${file}`, import.meta.url));

/**
 * A fixed manifest key, so the same source builds the same bytes.
 *
 * Astro generates a random AES key per build and embeds it, encoded, in the server manifest, which
 * made every build of unchanged source a different front version: `dist/server/entry.mjs` differed
 * in that one value and nothing else. A stored front is named by the fingerprint of its bytes and
 * provenance is meant to be checkable, so a rebuild from the same commit has to produce the same
 * version — otherwise nothing can ever confirm that the artifact a site runs came from the tree
 * that was approved.
 *
 * This is not a secret: the key ships inside the bundle it encrypts, and the runtime that renders
 * these pages carries it too. It is only ever *our* manifest. If a design ever reads a value
 * through `astro:env`, revisit this: a build-time key that is public in one repository must not be
 * what encrypts anything that has to stay private.
 */
process.env.ASTRO_KEY ||= "JAmC3tzD3Dz6lSbW+D0odysUWKWZLRYC3isKG7AiMsE=";

/**
 * The content contract this front reads, declared once in package.json. It is not a build
 * setting: every build copies it into dist/content-contract.txt, and packages/sites stores a
 * build only when that file says which contract it reads, and refuses one whose declaration is
 * not the contract the engine serves. A build with no declaration is never stored.
 */
const { contentContract } = JSON.parse(readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"));
if (typeof contentContract !== "string" || contentContract.trim() === "") {
	throw new Error("front/package.json declares no contentContract: a build must say which content contract it reads");
}

/** Writes the declaration into the build root, where packaging reads it. */
function contentContractFile() {
	let outDir;
	return {
		name: "wh-content-contract",
		hooks: {
			"astro:config:done": ({ config }) => {
				outDir = config.outDir;
			},
			"astro:build:done": async ({ logger }) => {
				const { writeFile } = await import("node:fs/promises");
				await writeFile(new URL("content-contract.txt", outDir), `${contentContract}\n`, "utf8");
				logger.info(`content contract ${contentContract} written to dist/content-contract.txt`);
			},
		},
	};
}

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
		resolve: {
			alias: [
				{ find: /^emdash$/, replacement: kit("emdash.ts") },
				{ find: /^emdash\/ui$/, replacement: kit("ui.ts") },
				{ find: /^emdash\/page$/, replacement: kit("page.ts") },
			],
		},
		css: { lightningcss: { exclude: Features.LightDark } },
		ssr: { optimizeDeps: { include: ["astro-iconset/components"] } },
	},
	integrations: [
		// The build's own declaration of the contract it reads (package.json → dist).
		contentContractFile(),
		// Development only: answers the content contract from the workspace's review snapshot
		// (WH_REVIEW_SNAPSHOT). A no-op unless `astro dev`, so no build contains a reader.
		devContent(contentContract),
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
	fonts: [...baseFonts, ...designFonts].filter((font, index, all) => all.findIndex((other) => other.cssVariable === font.cssVariable) === index),
	devToolbar: { enabled: false },
});
