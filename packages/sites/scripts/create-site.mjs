#!/usr/bin/env node
/**
 * Create a site from the current release and print each step's time.
 *
 *   node packages/sites/scripts/create-site.mjs <siteId> "<title>" [--delete] [--release <engine>] [--namespace] [--url <https://host>]
 *
 * --namespace puts the Worker in the Workers for Platforms namespace; --url gives the address
 * it answers on (a test hostname mapped in the dispatcher's HOSTS).
 * --delete removes the site afterwards (for timing runs on disposable sites).
 * Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and PLATFORM_SIGNING_KEY_FILE.
 */
import { readFileSync } from "node:fs";

import { cloudflare } from "../src/cloudflare.ts";
import { createSite, deleteSite } from "../src/provision.ts";
import { openRelease, r2RestStore } from "../src/release.ts";

const [siteId, title = "My site", ...flags] = process.argv.slice(2);
const flag = (name) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined);
const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN };
const cf = cloudflare(account);
const signingJwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;

const release = await openRelease(r2RestStore(account), flag("--release"), flag("--front"));
console.log(`release ${release.manifest.version}`);
try {
	const site = await createSite(cf, release, { siteId, title, signingJwk, placement: flags.includes("--namespace") ? "namespace" : undefined, url: flag("--url"), log: ({ step, ms }) => console.log(`  ${step}${ms ? `: ${ms} ms` : ""}`) });
	console.log(`created ${site.url} in ${(site.ms / 1000).toFixed(1)} s; MCP token ${site.mcpToken ? "minted" : "missing"}`);
} finally {
	if (flags.includes("--delete")) {
		await deleteSite(cf, siteId);
		console.log("deleted");
	}
}
