#!/usr/bin/env node
/**
 * Mint a narrow API token for an external content pipeline on one site.
 *
 *   node packages/sites/scripts/mint-pipeline-token.mjs <siteId> <tokenFile> [--name <label>] [--url <origin>]
 *
 * The token may read and write content and media on that site and nothing else (no schema,
 * menus, settings or MCP). It is printed once, to the site's own API, and stored here only in
 * `tokenFile`, mode 0600, so a pipeline can read it and no shell history or log holds it.
 * What to call with it: docs/CONTENT-V2.md.
 *
 * Needs CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN) and PLATFORM_SIGNING_KEY_FILE.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";

import { mintPipelineToken, siteNames } from "../src/provision.ts";

const [siteId, tokenFile, ...rest] = process.argv.slice(2);
if (!siteId || !tokenFile) {
	console.error("usage: mint-pipeline-token.mjs <siteId> <tokenFile> [--name <label>] [--url <origin>]");
	process.exit(2);
}
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const jwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE ?? "", "utf8")).private;
const token = await mintPipelineToken(siteId, jwk, flag("--name") ?? `content pipeline ${new Date().toISOString().slice(0, 10)}`, flag("--url") ?? siteNames(siteId).url);
writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
chmodSync(tokenFile, 0o600);
console.log(`pipeline token for ${siteId} written to ${tokenFile} (mode 0600); it cannot be read back`);
