#!/usr/bin/env node
/**
 * Compare a legacy HelloAda site with its imported platform site, URL by URL.
 *
 *   node packages/sites/scripts/parity.mjs --old https://oceanicvibes.com --new https://site.weareheadless.site \
 *     [--gate proof|switch] [--urls routes.txt] [--design-explanations explanations.json] [--out report.json] [--json]
 *
 * The URL set is the old site's sitemap + the optional static manifest file (`--urls`) + every
 * internal page link found by crawling the old site. For each path the script compares status
 * (and redirect target), title, meta description, canonical, hreflang, OG/Twitter tags, H1,
 * normalised main text, image count and every image resolving. It also compares robots.txt and
 * sitemap.xml.
 *
 * Diffs are structural or design. Every diff is "unexplained" until an explanation entry names
 * its path + field (or `*`); each entry carries a `reason` and a `category` (for the proof report
 * `design` is used for presentation diffs, `legacy-defect` / `platform` for others). The script
 * exits non-zero when any diff is unexplained. `--gate proof` (default) allows any explanation
 * category and wildcard paths; `--gate switch` requires exact-URL `platform`/`legacy-defect`
 * explanations, rejects design and main-content text diffs, and fails on wildcard explanations.
 *
 * Explanation file shape (JSON):
 *   { "explanations": [ { "path": "*", "field": "h1", "category": "design", "reason": "..." } ] }
 * `path` may be a path or "*"; `field` may be a field name, "og", "images", a prefix "og:*", or "*".
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const isMain = (() => {
	try {
		return process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(SELF);
	} catch {
		return false;
	}
})();
if (isMain && !process.execArgv.includes("--experimental-transform-types")) {
	const child = spawnSync(process.execPath, ["--experimental-transform-types", SELF, ...process.argv.slice(2)], {
		stdio: "inherit",
		env: process.env,
	});
	process.exit(child.status ?? 1);
}

const {
	checkGate,
	compareFlow,
	comparePageFacts,
	compareRobots,
	compareSitemapPaths,
	explainDiffs,
	extractInternalLinks,
	extractPageFacts,
	extractPageFlows,
	normalizeFlowTarget,
	normalizePath,
	parseRobotsTxt,
	parseSitemapXml,
	parseUrlsFileContent,
} = await import("../src/parity.ts");

function usage() {
	return [
		"usage: node packages/sites/scripts/parity.mjs --old <https url> --new <https url> [options]",
		"options:",
		"  --gate <proof|switch>         explanation gate (default proof; switch allows only exact platform/legacy-defect explanations)",
		"  --urls <file>                 extra routes (one path/URL per line, or JSON array): static manifest",
		"  --design-explanations <file>  JSON explanations for diffs (path/field/reason/category)",
		"  --out <file>                  write the JSON report to this path",
		"  --json                        print the JSON report instead of the human summary",
		"  --crawl-limit <n>             maximum old pages crawled for internal links (default 200)",
		"  --concurrency <n>             page/image fetch concurrency (default 6)",
	].join("\n");
}

class Refusal extends Error {}

export function parseArgs(argv) {
	const out = { old: null, new: null, gate: "proof", urls: null, explanations: null, out: null, json: false, crawlLimit: 200, concurrency: 6 };
	const seen = new Set();
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			out.help = true;
			continue;
		}
		if (arg === "--json") {
			out.json = true;
			continue;
		}
		if (["--old", "--new", "--gate", "--urls", "--design-explanations", "--out", "--crawl-limit", "--concurrency"].includes(arg)) {
			if (seen.has(arg)) throw new Refusal(`${arg} was given twice`);
			seen.add(arg);
			const value = argv[++i];
			if (value === undefined || value.startsWith("--")) throw new Refusal(`${arg} needs a value`);
			if (arg === "--old") out.old = value;
			if (arg === "--gate") out.gate = value;
			if (arg === "--new") out.new = value;
			if (arg === "--urls") out.urls = value;
			if (arg === "--design-explanations") out.explanations = value;
			if (arg === "--out") out.out = value;
			if (arg === "--crawl-limit") out.crawlLimit = Number(value);
			if (arg === "--concurrency") out.concurrency = Number(value);
			continue;
		}
		throw new Refusal(`unknown argument: ${arg}`);
	}
	if (out.help) return out;
	for (const [flag, value] of [["--old", out.old], ["--new", out.new]]) {
		if (!value) throw new Refusal(`${flag} is required`);
		let url;
		try {
			url = new URL(value);
		} catch {
			throw new Refusal(`${flag} "${value}" is not a URL`);
		}
		if (url.protocol !== "https:" && url.protocol !== "http:") throw new Refusal(`${flag} must be http or https`);
		if (url.search || url.hash) throw new Refusal(`${flag} must not carry a query or hash`);
	}
	if (out.gate !== "proof" && out.gate !== "switch") throw new Refusal('--gate must be "proof" or "switch"');
	if (!Number.isInteger(out.crawlLimit) || out.crawlLimit < 1 || out.crawlLimit > 2000) throw new Refusal("--crawl-limit must be an integer 1..2000");
	if (!Number.isInteger(out.concurrency) || out.concurrency < 1 || out.concurrency > 32) throw new Refusal("--concurrency must be an integer 1..32");
	return out;
}

function loadExplanations(path) {
	if (!path) return [];
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`cannot read explanations file ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.explanations) ? parsed.explanations : null;
	if (!list) throw new Error(`explanations file ${path} must be a JSON array or { "explanations": [...] }`);
	const out = [];
	for (const [index, entry] of list.entries()) {
		if (!entry || typeof entry !== "object") throw new Error(`explanation ${index} must be an object`);
		if (typeof entry.reason !== "string" || !entry.reason.trim()) throw new Error(`explanation ${index} needs a non-empty reason`);
		if (entry.field !== undefined && typeof entry.field !== "string") throw new Error(`explanation ${index} field must be a string`);
		if (entry.path !== undefined && typeof entry.path !== "string") throw new Error(`explanation ${index} path must be a string`);
		if (entry.category !== undefined && typeof entry.category !== "string") throw new Error(`explanation ${index} category must be a string`);
		out.push({
			...(entry.path !== undefined ? { path: entry.path } : {}),
			...(entry.field !== undefined ? { field: entry.field } : {}),
			reason: entry.reason.trim(),
			...(entry.category !== undefined ? { category: entry.category.trim() } : {}),
		});
	}
	return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const UA = "weareheadless-parity/1.0";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = next;
			next += 1;
			if (index >= items.length) return;
			out[index] = await fn(items[index], index);
		}
	});
	await Promise.all(workers);
	return out;
}

function createFetcher(origin, cache, exact = false) {
	return async function getPath(path) {
		let key;
		if (exact) {
			const queryAt = path.indexOf("?");
			let pathname = queryAt >= 0 ? path.slice(0, queryAt) : path;
			const search = queryAt >= 0 ? path.slice(queryAt).split("#")[0] : "";
			if (!pathname.startsWith("/")) pathname = `/${pathname}`;
			key = pathname.replace(/\/{2,}/g, "/") + search;
		} else {
			key = normalizePath(path) + (path.includes("?") ? `?${path.split("?")[1]}` : "");
		}
		if (cache.has(key)) return cache.get(key);
		const url = `${origin}${key}`;
		let result;
		try {
			const response = await fetch(url, {
				method: "GET",
				redirect: "manual",
				headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5" },
				signal: AbortSignal.timeout(30_000),
			});
			const text = await response.text().catch(() => "");
			result = {
				status: response.status,
				location: response.headers.get("location"),
				contentType: response.headers.get("content-type") ?? "",
				text,
			};
		} catch (error) {
			result = { error: error instanceof Error ? error.message : String(error), status: 0, contentType: "", text: "" };
		}
		cache.set(key, result);
		return result;
	};
}

function createImageResolver() {
	const cache = new Map();
	return async function resolveImage(url) {
		if (cache.has(url)) return cache.get(url);
		let status;
		if (!/^https?:\/\//i.test(url)) {
			status = { ok: false, status: "not-http" };
		} else {
			try {
				const response = await fetch(url, {
					method: "GET",
					redirect: "follow",
					headers: { "user-agent": UA, accept: "image/*,video/*,*/*;q=0.5" },
					signal: AbortSignal.timeout(30_000),
				});
				const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
				try {
					await response.body?.cancel();
				} catch {
					/* body already closed */
				}
				const ok =
					response.status >= 200 &&
					response.status < 300 &&
					(contentType.startsWith("image/") ||
						contentType.startsWith("video/") ||
						contentType.startsWith("application/octet-stream") ||
						/\.(?:jpe?g|png|gif|webp|avif|svg|jxl|bmp|mp4|webm|mov)(?:\?|$)/i.test(url));
				status = { ok, status: response.status, contentType };
			} catch (error) {
				status = { ok: false, status: error instanceof Error ? error.message : String(error) };
			}
		}
		cache.set(url, status);
		return status;
	};
}

function absoluteUrl(value, base) {
	try {
		return new URL(value, base).href;
	} catch {
		return null;
	}
}

async function fetchSitemap(fetchPath, origin, path = "/sitemap.xml", depth = 0, visited = new Set()) {
	const key = normalizePath(path);
	if (visited.has(key) || depth > 2) return { status: 200, paths: [], error: null };
	visited.add(key);
	const result = await fetchPath(key);
	if (result.error) return { status: 0, paths: [], error: result.error };
	if (result.status !== 200) return { status: result.status, paths: [], error: null };
	const parsed = parseSitemapXml(result.text);
	const paths = [];
	const children = [];
	for (const loc of parsed.locs) {
		let url;
		try {
			url = new URL(loc);
		} catch {
			continue;
		}
		if (url.origin === origin && parsed.kind === "index") {
			children.push(normalizePath(url.pathname) + url.search);
		} else if (parsed.kind !== "index") {
			// A legacy sitemap names its public canonical host even when fetched from the legacy
			// workers.dev address; parity compares paths, so the origin is reduced here.
			paths.push(normalizePath(url.pathname) + url.search);
		}
	}
	for (const child of children) {
		const nested = await fetchSitemap(fetchPath, origin, child, depth + 1, visited);
		if (nested.error) return { status: nested.status, paths, error: nested.error };
		paths.push(...nested.paths);
	}
	return { status: result.status, paths: [...new Set(paths)].sort(), error: null };
}

async function crawlOldSite(fetchPath, origin, seeds, limit) {
	const queue = [...seeds].filter((path) => path.startsWith("/"));
	const seen = new Set(queue);
	const visited = new Set();
	let pagesRead = 0;
	while (queue.length > 0 && pagesRead < limit) {
		const path = queue.shift();
		if (visited.has(path)) continue;
		visited.add(path);
		const result = await fetchPath(path);
		if (!result || result.error || result.status !== 200) continue;
		if (!/text\/html/i.test(result.contentType ?? "")) continue;
		pagesRead += 1;
		let links = [];
		try {
			links = extractInternalLinks(result.text, `${origin}${path}`, origin);
		} catch {
			links = [];
		}
		for (const link of links) {
			if (seen.has(link)) continue;
			seen.add(link);
			queue.push(link);
		}
		if (seen.size > limit * 10) break;
	}
	return [...seen].sort();
}

function isHtml(result) {
	return /text\/html/i.test(result.contentType ?? "");
}

function redirectTarget(location, requestUrl, origin) {
	if (!location) return null;
	const origins = Array.isArray(origin) ? origin : [origin];
	try {
		const url = new URL(location, requestUrl);
		url.hash = "";
		if (origins.includes(url.origin)) return normalizePath(url.pathname) + url.search;
		return `${url.origin}${normalizePath(url.pathname)}${url.search}`;
	} catch {
		return location.trim();
	}
}

function loadManifest(path) {
	if (!path) return [];
	let content;
	try {
		content = readFileSync(path, "utf8");
	} catch (error) {
		throw new Error(`cannot read urls file ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return parseUrlsFileContent(content);
}

async function main() {
	let args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`parity: ${error instanceof Error ? error.message : String(error)}`);
		console.error(usage());
		process.exit(2);
	}
	if (args.help) {
		console.log(usage());
		return;
	}
	let explanations;
	let manifestPaths;
	try {
		explanations = loadExplanations(args.explanations);
		manifestPaths = loadManifest(args.urls);
	} catch (error) {
		console.error(`parity: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(2);
	}

	const oldUrl = new URL(args.old);
	const newUrl = new URL(args.new);
	const oldOrigin = oldUrl.origin;
	const newOrigin = newUrl.origin;
	const oldRequestBase = `${oldOrigin}${normalizePath(oldUrl.pathname)}`;
	const newRequestBase = `${newOrigin}${normalizePath(newUrl.pathname)}`;

	// Every path is resolved against the base path given on the command line; normal use is root.
	const pathOf = (path) => (oldUrl.pathname === "/" || oldUrl.pathname === "" ? path : normalizePath(oldUrl.pathname.replace(/\/$/, "")) + path);

	const oldCache = new Map();
	const newCache = new Map();
	const oldFetchBase = createFetcher(oldOrigin, oldCache);
	const newFetch = createFetcher(newOrigin, newCache);
	const oldFetch = (path) => oldFetchBase(pathOf(path));
	const oldFlowFetch = createFetcher(oldOrigin, new Map(), true);
	const newFlowFetch = createFetcher(newOrigin, new Map(), true);
	const resolveImage = createImageResolver();
	const flows = new Map();
	const registerFlows = (html, pageUrl, origin, side, page) => {
		for (const flow of extractPageFlows(html, pageUrl, origin)) {
			const entry = flows.get(flow.target) ?? { target: flow.target, kinds: new Set(), oldPages: new Set(), newPages: new Set() };
			entry.kinds.add(flow.kind);
			(side === "old" ? entry.oldPages : entry.newPages).add(page);
			flows.set(flow.target, entry);
		}
	};
	const effectiveHtml = async (fetchExact, origin, requestUrl, result, depth = 0) => {
		if (result.status === 200 && isHtml(result)) return { html: result.text, url: requestUrl };
		if (!REDIRECT_STATUSES.has(result.status) || !result.location || depth >= 3) return null;
		let nextTarget;
		try {
			const url = new URL(result.location, requestUrl);
			url.hash = "";
			if (url.origin !== origin) return null;
			nextTarget = normalizeFlowTarget(url);
		} catch {
			return null;
		}
		const next = await fetchExact(nextTarget);
		return effectiveHtml(fetchExact, origin, `${origin}${nextTarget}`, next, depth + 1);
	};

	const oldSitemap = await fetchSitemap((path) => oldFetch(path), oldOrigin, `${oldUrl.pathname.replace(/\/$/, "") || ""}/sitemap.xml` === "/sitemap.xml" ? "/sitemap.xml" : normalizePath(`${oldUrl.pathname.replace(/\/$/, "")}/sitemap.xml`));
	const newSitemap = await fetchSitemap((path) => newFetch(path), newOrigin, "/sitemap.xml");
	const oldRobots = await oldFetch("/robots.txt");
	const newRobots = await newFetch("/robots.txt");

	const seeds = new Set(["/", ...oldSitemap.paths, ...manifestPaths].map((path) => (path.startsWith("/") ? path : normalizePath(path))));
	const crawled = await crawlOldSite(oldFetch, oldOrigin, seeds, args.crawlLimit);
	const allPaths = [...new Set([...seeds, ...crawled].map((path) => normalizePath(path) + (path.includes("?") ? `?${path.split("?")[1]}` : "")))].sort();

	const pages = [];
	for (const path of allPaths) {
		const oldResult = await oldFetch(path);
		const newResult = await newFetch(path);
		const oldRequestUrl = `${oldOrigin}${pathOf(path)}`;
		const newRequestUrl = `${newOrigin}${pathOf(path)}`;
		const rawDiffs = [];
		if (oldResult.error || newResult.error) {
			rawDiffs.push({
				field: "fetch",
				kind: "structural",
				old: oldResult.error ?? oldResult.status,
				new: newResult.error ?? newResult.status,
				note: "HTTP request failed",
			});
			pages.push(finalizePage(path, oldRequestUrl, newRequestUrl, oldResult, newResult, null, rawDiffs, explanations, args.gate));
			continue;
		}
		if (oldResult.status !== newResult.status) {
			rawDiffs.push({ field: "status", kind: "structural", old: oldResult.status, new: newResult.status });
		}
		if (REDIRECT_STATUSES.has(oldResult.status) || REDIRECT_STATUSES.has(newResult.status)) {
			const oldTarget = redirectTarget(oldResult.location, oldRequestUrl, [oldOrigin, newOrigin]);
			const newTarget = redirectTarget(newResult.location, newRequestUrl, [oldOrigin, newOrigin]);
			if (REDIRECT_STATUSES.has(oldResult.status) && REDIRECT_STATUSES.has(newResult.status)) {
				if (oldTarget !== newTarget) {
					rawDiffs.push({ field: "redirectTarget", kind: "structural", old: oldTarget, new: newTarget });
				}
			}
		}
		let oldFacts = null;
		let newFacts = null;
		if (oldResult.status === 200 && newResult.status === 200 && isHtml(oldResult) && isHtml(newResult)) {
			oldFacts = extractPageFacts(oldResult.text, oldRequestUrl);
			newFacts = extractPageFacts(newResult.text, newRequestUrl);
			const oldImageUrls = [...new Set(oldFacts.images.map((image) => image.url))];
			const newImageUrls = [...new Set(newFacts.images.map((image) => image.url))];
			const [oldImageStatuses, newImageStatuses] = await Promise.all([
				mapLimit(oldImageUrls, args.concurrency, async (url) => [url, await resolveImage(url)]),
				mapLimit(newImageUrls, args.concurrency, async (url) => [url, await resolveImage(url)]),
			]);
			const oldImageStatus = new Map(oldImageStatuses);
			const newImageStatus = new Map(newImageStatuses);
			const oldOgImages = Object.entries(oldFacts.og).filter(([key]) => /^(?:og:image(?::(?:url|secure_url))?|twitter:image(?::src)?)$/i.test(key));
			const newOgImages = Object.entries(newFacts.og).filter(([key]) => /^(?:og:image(?::(?:url|secure_url))?|twitter:image(?::src)?)$/i.test(key));
			const oldOgStatus = new Map();
			for (const [, value] of oldOgImages) {
				const abs = absoluteUrl(value, oldFacts.url);
				if (abs) oldOgStatus.set(abs, await resolveImage(abs));
			}
			const newOgStatus = new Map();
			for (const [, value] of newOgImages) {
				const abs = absoluteUrl(value, newFacts.url);
				if (abs) newOgStatus.set(abs, await resolveImage(abs));
			}
			const sameOgImage = (oldValue, newValue) => {
				const oldAbs = absoluteUrl(oldValue, oldFacts.url);
				const newAbs = absoluteUrl(newValue, newFacts.url);
				if (oldAbs && newAbs && oldAbs === newAbs) return true;
				const oldOk = oldAbs ? oldOgStatus.get(oldAbs)?.ok : false;
				const newOk = newAbs ? newOgStatus.get(newAbs)?.ok : false;
				return Boolean(oldOk && newOk);
			};
			rawDiffs.push(
				...comparePageFacts(oldFacts, newFacts, {
					oldOrigin,
					newOrigin: newOrigin,
					oldImageStatus,
					newImageStatus,
					sameOgImage,
				}),
			);
			for (const [key, value] of newOgImages) {
				const abs = absoluteUrl(value, newFacts.url);
				if (!abs) continue;
				const status = await resolveImage(abs);
				if (!status.ok) {
					rawDiffs.push({
						field: "ogImageResolve",
						kind: "structural",
						new: { tag: key, url: abs, status: status.status },
						note: "new OG image did not resolve",
					});
				}
			}
		} else if (oldResult.status === 200 && newResult.status === 200 && isHtml(oldResult) !== isHtml(newResult)) {
			rawDiffs.push({
				field: "contentType",
				kind: "structural",
				old: oldResult.contentType,
				new: newResult.contentType,
			});
		}
		pages.push(finalizePage(path, oldRequestUrl, newRequestUrl, oldResult, newResult, { oldFacts, newFacts }, rawDiffs, explanations, args.gate));
		const oldPage = await effectiveHtml(oldFlowFetch, oldOrigin, oldRequestUrl, oldResult);
		const newPage = await effectiveHtml(newFlowFetch, newOrigin, newRequestUrl, newResult);
		if (oldPage) registerFlows(oldPage.html, oldPage.url, oldOrigin, "old", path);
		if (newPage) registerFlows(newPage.html, newPage.url, newOrigin, "new", path);
	}

	// Every live flow the compared pages point at (links, form actions, inline-script requests).
	const flowRecords = [];
	const flowDiffs = [];
	for (const target of [...flows.keys()].sort()) {
		const entry = flows.get(target);
		const oldResult = await oldFlowFetch(target);
		const newResult = await newFlowFetch(target);
		const oldRequestUrl = `${oldOrigin}${target}`;
		const newRequestUrl = `${newOrigin}${target}`;
		const kinds = [...entry.kinds].sort();
		const diff = compareFlow(
			{
				target,
				kinds,
				oldStatus: oldResult.status,
				newStatus: newResult.status,
				oldLocation: oldResult.location ?? null,
				newLocation: newResult.location ?? null,
				oldError: oldResult.error ?? null,
				newError: newResult.error ?? null,
				oldRequestUrl,
				newRequestUrl,
			},
			{ oldOrigin, newOrigin },
		);
		const explained = diff ? explainDiffs([diff], target, explanations, args.gate)[0] : null;
		flowRecords.push({
			target,
			kinds,
			discoveredOn: { old: [...entry.oldPages].sort(), new: [...entry.newPages].sort() },
			old: { status: oldResult.status, ...(oldResult.location ? { location: oldResult.location } : {}), ...(oldResult.error ? { error: oldResult.error } : {}) },
			new: { status: newResult.status, ...(newResult.location ? { location: newResult.location } : {}), ...(newResult.error ? { error: newResult.error } : {}) },
			resolved: Boolean(!diff || explained?.explained),
			diff: explained,
		});
		if (explained) flowDiffs.push({ path: target, ...explained });
	}

	// Site-level checks.
	const siteDiffs = [];
	if (oldSitemap.status !== newSitemap.status && oldSitemap.error === null && newSitemap.error === null) {
		siteDiffs.push({ field: "sitemapStatus", kind: "structural", path: "/sitemap.xml", old: oldSitemap.status, new: newSitemap.status });
	}
	if (oldSitemap.error || newSitemap.error) {
		siteDiffs.push({ field: "sitemapFetch", kind: "structural", path: "/sitemap.xml", old: oldSitemap.error ?? oldSitemap.status, new: newSitemap.error ?? newSitemap.status });
	}
	const sitemapDiffs = compareSitemapPaths(oldSitemap.paths, newSitemap.paths).map((diff) => ({ ...diff, path: "/sitemap.xml" }));
	siteDiffs.push(...sitemapDiffs);

	if (oldRobots.error || newRobots.error) {
		siteDiffs.push({ field: "robotsFetch", kind: "structural", path: "/robots.txt", old: oldRobots.error ?? oldRobots.status, new: newRobots.error ?? newRobots.status });
	} else if (oldRobots.status !== newRobots.status) {
		siteDiffs.push({ field: "robotsStatus", kind: "structural", path: "/robots.txt", old: oldRobots.status, new: newRobots.status });
	} else if (oldRobots.status === 200 && newRobots.status === 200) {
		const robotsDiffs = compareRobots(parseRobotsTxt(oldRobots.text), parseRobotsTxt(newRobots.text), { oldOrigin, newOrigin }).map((diff) => ({
			...diff,
			path: "/robots.txt",
		}));
		siteDiffs.push(...robotsDiffs);
	} else if (oldRobots.status !== newRobots.status) {
		siteDiffs.push({ field: "robotsStatus", kind: "structural", path: "/robots.txt", old: oldRobots.status, new: newRobots.status });
	}

	const siteExplained = siteDiffs.map((diff) => explainDiffs([diff], diff.path ?? "/", explanations, args.gate)[0]);

	const flatten = (entries) => entries.flatMap((entry) => entry.diffs.map((diff) => ({ path: entry.path, ...diff })));
	const allPageDiffs = flatten(pages);
	const allSiteDiffs = siteExplained.map((diff) => ({ path: diff.path ?? "/", ...diff }));
	const allDiffs = [...allPageDiffs, ...allSiteDiffs, ...flowDiffs];
	const unexplainedDiffs = allDiffs.filter((diff) => !diff.explained);
	const explainedByCategory = {};
	for (const diff of allDiffs) {
		if (!diff.explained) continue;
		const category = diff.explanation?.category ?? "design";
		explainedByCategory[category] = (explainedByCategory[category] ?? 0) + 1;
	}
	const designDiffs = allDiffs.filter((diff) => diff.kind === "design" || diff.explanation?.category === "design");
	const gateResult = checkGate(args.gate, allDiffs, explanations);
	const gateFailures = gateResult.failures;
	const ok = unexplainedDiffs.length === 0 && gateResult.ok;

	const report = {
		old: oldOrigin,
		new: newOrigin,
		gate: args.gate,
		generatedAt: new Date().toISOString(),
		sources: {
			oldSitemap: oldSitemap.paths,
			manifest: manifestPaths,
			crawl: crawled.filter((path) => !oldSitemap.paths.includes(path) && !manifestPaths.includes(path)),
		},
		urls: allPaths,
		robots: { oldStatus: oldRobots.status, newStatus: newRobots.status },
		sitemap: {
			oldStatus: oldSitemap.status,
			newStatus: newSitemap.status,
			oldPaths: oldSitemap.paths,
			newPaths: newSitemap.paths,
		},
		pages: pages.map((page) => ({
			path: page.path,
			oldUrl: page.oldUrl,
			newUrl: page.newUrl,
			oldStatus: page.oldStatus,
			newStatus: page.newStatus,
			diffs: page.diffs,
			unexplained: page.unexplained,
		})),
		site: { diffs: siteExplained },
		flows: flowRecords,
		summary: {
			gate: args.gate,
			urls: allPaths.length,
			pages: pages.length,
			flows: flowRecords.length,
			unresolvedFlows: flowRecords.filter((flow) => !flow.resolved).length,
			diffCount: allDiffs.length,
			unexplained: unexplainedDiffs.length,
			explained: allDiffs.length - unexplainedDiffs.length,
			designDiffs: designDiffs.length,
			explainedByCategory,
			unexplainedDiffs,
			gateFailures,
			ok,
		},
	};

	// Keep JSON serialisable and free of undefined.
	const cleanReport = JSON.parse(JSON.stringify(report));
	if (args.out) {
		mkdirSync(dirname(resolve(args.out)), { recursive: true });
		writeFileSync(args.out, `${JSON.stringify(cleanReport, null, 2)}\n`);
	}
	if (args.json) {
		console.log(JSON.stringify(cleanReport, null, 2));
	} else {
		printHuman(cleanReport);
	}
	process.exitCode = cleanReport.summary.ok ? 0 : 1;
}

function finalizePage(path, oldUrl, newUrl, oldResult, newResult, facts, rawDiffs, explanations, gate) {
	const explained = explainDiffs(rawDiffs, path, explanations, gate);
	const unexplained = explained.filter((diff) => !diff.explained).length;
	return {
		path,
		oldUrl,
		newUrl,
		oldStatus: oldResult.status,
		newStatus: newResult.status,
		diffs: explained,
		unexplained,
	};
}

function reexplainSiteDiff() {
	return {};
}

function printHuman(report) {
	const lines = [];
	lines.push(`parity: ${report.old} -> ${report.new}`);
	lines.push(`gate: ${report.gate ?? "proof"}`);
	lines.push(`urls: ${report.urls.length} (old sitemap ${report.sources.oldSitemap.length}, manifest ${report.sources.manifest.length}, crawled extra ${report.sources.crawl.length})`);
	const gateFailures = report.summary.gateFailures ?? [];
	for (const page of report.pages) {
		const pageGateFailed = gateFailures.some((failure) => failure.path === page.path);
		const marker = page.unexplained > 0 || pageGateFailed ? "UNEXPLAINED" : page.diffs.some((diff) => diff.kind === "design" || diff.explanation?.category === "design") ? "design" : page.diffs.length ? "explained" : "ok";
		lines.push(`  [${marker}] ${page.path} (old ${page.oldStatus}, new ${page.newStatus})`);
		for (const diff of page.diffs) {
			const tag = diff.explained ? `explained:${diff.explanation?.category ?? "design"}` : "UNEXPLAINED";
			const note = diff.note ? ` — ${diff.note}` : "";
			lines.push(`      ${diff.field} [${diff.kind}/${tag}]${note}`);
			if (diff.explained && diff.explanation?.reason) lines.push(`          reason: ${diff.explanation.reason}`);
		}
	}
	if (report.flows?.length) {
		lines.push(`flows (${report.flows.length}):`);
		for (const flow of report.flows) {
			const marker = flow.diff && !flow.diff.explained ? "UNEXPLAINED" : flow.diff ? "explained" : "ok";
			const kinds = flow.kinds.join(",");
			const oldInfo = flow.old.error ? `error ${flow.old.error}` : String(flow.old.status);
			const newInfo = flow.new.error ? `error ${flow.new.error}` : String(flow.new.status);
			lines.push(`  [${marker}] ${flow.target} (${kinds}; old ${oldInfo}, new ${newInfo})`);
			if (flow.diff) {
				const tag = flow.diff.explained ? `explained:${flow.diff.explanation?.category ?? "design"}` : "UNEXPLAINED";
				lines.push(`      ${flow.diff.field} [${flow.diff.kind}/${tag}]${flow.diff.note ? ` — ${flow.diff.note}` : ""}`);
				if (flow.diff.explained && flow.diff.explanation?.reason) lines.push(`          reason: ${flow.diff.explanation.reason}`);
			}
		}
	}
	if (report.site.diffs.length) {
		lines.push(`site checks:`);
		for (const diff of report.site.diffs) {
			const tag = diff.explained ? `explained:${diff.explanation?.category ?? "design"}` : "UNEXPLAINED";
			lines.push(`  ${diff.field} [${diff.kind}/${tag}]${diff.note ? ` — ${diff.note}` : ""}`);
			if (!diff.explained) {
				if (diff.field === "sitemap") lines.push(`      missing in new: ${JSON.stringify(diff.new?.missingInNew ?? [])}; extra in new: ${JSON.stringify(diff.new?.extraInNew ?? [])}`);
				if (diff.field === "robots" || diff.field === "robotsSitemap") lines.push(`      old=${JSON.stringify(diff.old)} new=${JSON.stringify(diff.new)}`);
			}
			if (diff.explained && diff.explanation?.reason) lines.push(`          reason: ${diff.explanation.reason}`);
		}
	}
	const s = report.summary;
	if (gateFailures.length) {
		lines.push(`gate failures:`);
		for (const failure of gateFailures) {
			lines.push(`  [${failure.code}] ${failure.path} ${failure.field}${failure.category ? ` (${failure.category})` : ""} — ${failure.reason}`);
		}
	}
	lines.push(`summary: ${s.pages} pages, ${s.flows ?? 0} flows, ${s.diffCount} diffs, ${s.unexplained} unexplained, ${s.designDiffs} design-only, categories ${JSON.stringify(s.explainedByCategory)}`);
	const gateLabel = report.gate === "switch" ? "switch gate" : "proof gate";
	lines.push(`result: ${s.ok ? `PASS (zero unexplained diffs, ${gateLabel})` : `FAIL (${gateLabel}: ${s.unexplained} unexplained, ${gateFailures.length} gate failure(s))`}`);
	console.log(lines.join("\n"));
}

if (isMain) await main();
