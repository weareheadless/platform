import test from "node:test";
import assert from "node:assert/strict";

import {
	checkGate,
	compareFlow,
	comparePageFacts,
	compareRobots,
	compareSitemapPaths,
	explainDiffs,
	extractInternalLinks,
	extractPageFacts,
	extractPageFlows,
	normalizeUrlForCompare,
	parseRobotsTxt,
	parseSitemapXml,
	parseUrlsFileContent,
} from "../src/parity.ts";
import { parseArgs } from "../scripts/parity.mjs";

const OLD = "https://legacy.example";
const NEW = "https://site.weareheadless.site";

function pageHtml(overrides = {}) {
	const {
		title = "Coaching in Yucatán &amp; Riviera",
		description = "Private coaching in the cenotes.",
		canonical = null,
		hreflang = {},
		og = { "og:title": "Coaching", "og:image": "https://images.example/a.jpg" },
		h1 = "Master your depth",
		main = "<p>First paragraph.</p><p>Second paragraph with a <a href=\"/about\">link</a>.</p>",
		images = ["/media/one.jpg"],
		chrome = "<nav><a href=\"/about\">About</a></nav><footer>Copyright</footer>",
	} = overrides;
	const links = [
		canonical ? `<link rel="canonical" href="${canonical}">` : "",
		...Object.entries(hreflang).map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}">`),
	].join("");
	const metas = [
		`<meta name="description" content="${description}">`,
		...Object.entries(og).map(([key, value]) => (key.startsWith("twitter:") ? `<meta name="${key}" content="${value}">` : `<meta property="${key}" content="${value}">`)),
	].join("");
	return `<!doctype html><html><head><title>${title}</title>${metas}${links}<script>ignored()</script><style>.x{}</style></head><body>${chrome}<main><h1>${h1}</h1>${main}${images.map((src) => `<img src="${src}" alt="photo">`).join("")}</main></body></html>`;
}

test("extractPageFacts reads SEO tags, H1, main text, images and background images", () => {
	const html = pageHtml({
		canonical: "/about",
		hreflang: { en: "/about", es: "https://legacy.example/es/sobre" },
		main: '<p>Hello <strong>there</strong></p><div style="background-image: url(&quot;/media/bg.jpg&quot;)"></div><nav>Hidden nav</nav>',
		images: ["/media/one.jpg", "https://cdn.example/two.png"],
	});
	const facts = extractPageFacts(html, `${OLD}/about`);
	assert.equal(facts.title, "Coaching in Yucatán & Riviera");
	assert.equal(facts.metaDescription, "Private coaching in the cenotes.");
	assert.equal(facts.canonical, "/about");
	assert.deepEqual(facts.hreflang, { en: "/about", es: "/es/sobre" });
	assert.equal(facts.og["og:title"], "Coaching");
	assert.deepEqual(facts.h1, ["Master your depth"]);
	assert.equal(facts.mainText, "Master your depth Hello there");
	assert.deepEqual(facts.images.map((image) => image.url), [
		`${OLD}/media/one.jpg`,
		"https://cdn.example/two.png",
		`${OLD}/media/bg.jpg`,
	]);
	assert.ok(!facts.mainText.includes("Copyright"));
	assert.ok(!facts.mainText.includes("Hidden nav"));
});

test("comparePageFacts reports structural and design diffs with kinds", () => {
	const oldFacts = extractPageFacts(
		pageHtml({ canonical: "https://legacy.example/about", hreflang: { en: "/about" }, og: { "og:title": "Old", "og:url": "https://legacy.example/about" } }),
		`${OLD}/about`,
	);
	const newFacts = extractPageFacts(
		pageHtml({
			title: "New title",
			description: "New description",
			canonical: "https://site.weareheadless.site/about",
			hreflang: { en: "/about", es: "/es/sobre" },
			og: { "og:title": "New", "og:url": "https://site.weareheadless.site/about" },
			h1: "New heading",
			main: "<p>Different body.</p>",
			images: ["/media/one.jpg", "/media/two.jpg"],
		}),
		`${NEW}/about`,
	);
	const diffs = comparePageFacts(oldFacts, newFacts, {
		oldOrigin: OLD,
		newOrigin: NEW,
		oldImageStatus: new Map([[`${OLD}/media/one.jpg`, { ok: true, status: 200 }]]),
		newImageStatus: new Map([
			[`${NEW}/media/one.jpg`, { ok: true, status: 200 }],
			[`${NEW}/media/two.jpg`, { ok: false, status: 404 }],
		]),
	});
	const byField = Object.fromEntries(diffs.map((diff) => [diff.field, diff]));
	assert.equal(byField.title.kind, "structural");
	assert.equal(byField.metaDescription.kind, "structural");
	assert.equal(byField.hreflang.kind, "structural");
	assert.equal(byField["og:title"].kind, "structural");
	assert.equal(byField.h1.kind, "design");
	assert.equal(byField.mainText.kind, "design");
	assert.equal(byField.imageCount.kind, "design");
	assert.equal(byField.imageResolve.kind, "structural");
	assert.equal(byField.canonical, undefined);
	assert.equal(byField["og:url"], undefined);
	assert.match(byField.mainText.note, /first difference/);
});

test("comparePageFacts accepts same-origin canonical paths and equivalent OG images", () => {
	const oldFacts = extractPageFacts(
		pageHtml({ canonical: "https://legacy.example/about", og: { "og:image": "https://legacy.example/media/a.jpg" } }),
		`${OLD}/about`,
	);
	const newFacts = extractPageFacts(
		pageHtml({ canonical: "https://site.weareheadless.site/about", og: { "og:image": "https://site.weareheadless.site/_emdash/api/media/file/abc" } }),
		`${NEW}/about`,
	);
	const same = comparePageFacts(oldFacts, newFacts, {
		oldOrigin: OLD,
		newOrigin: NEW,
		sameOgImage: () => true,
	});
	assert.deepEqual(same, []);
	const strict = comparePageFacts(oldFacts, newFacts, { oldOrigin: OLD, newOrigin: NEW });
	assert.deepEqual(strict.map((diff) => diff.field), ["og:image"]);
});

test("parity treats the old and new hosts as one site for absolute and relative URLs", () => {
	const legacy = "https://helloada-site-example.weareheadless.workers.dev";
	const live = "https://example.com";
	const oldFacts = extractPageFacts(
		pageHtml({
			canonical: `${live}/`,
			hreflang: { es: `${live}/`, en: `${live}/en/`, "x-default": `${live}/` },
			og: { "og:url": `${live}/` },
		}),
		`${legacy}/`,
	);
	const newFacts = extractPageFacts(
		pageHtml({
			canonical: "/",
			hreflang: { es: "/", en: "/en/", "x-default": "/" },
			og: { "og:url": "/" },
		}),
		`${live}/`,
	);
	assert.deepEqual(comparePageFacts(oldFacts, newFacts, { oldOrigin: legacy, newOrigin: live }), []);
	assert.equal(normalizeUrlForCompare("https://other.example/x", `${legacy}/`, [legacy, live]), "https://other.example/x");
	const robots = (sitemap) => parseRobotsTxt(`User-agent: *\nAllow: /\nSitemap: ${sitemap}\n`);
	assert.deepEqual(compareRobots(robots(`${live}/sitemap.xml`), robots(`${live}/sitemap.xml`), { oldOrigin: legacy, newOrigin: live }), []);
});

test("comparePageFacts detects a staging noindex robots meta tag", () => {
	const oldFacts = extractPageFacts(pageHtml(), `${OLD}/about`);
	const newFacts = extractPageFacts(pageHtml().replace("</head>", '<meta name="robots" content="noindex, nofollow"></head>'), `${NEW}/about`);
	const diffs = comparePageFacts(oldFacts, newFacts, { oldOrigin: OLD, newOrigin: NEW });
	assert.deepEqual(diffs.map((diff) => diff.field), ["metaRobots"]);
	assert.equal(diffs[0].kind, "structural");
	assert.equal(diffs[0].old, null);
	assert.equal(diffs[0].new, "noindex, nofollow");
});

test("parseSitemapXml and compareSitemapPaths compare URL sets, including sitemap indexes", () => {
	const index = parseSitemapXml('<?xml version="1.0"?><sitemapindex><sitemap><loc>https://site.example/sitemap-posts.xml</loc></sitemap></sitemapindex>');
	assert.equal(index.kind, "index");
	assert.deepEqual(index.locs, ["https://site.example/sitemap-posts.xml"]);
	const urlset = parseSitemapXml('<urlset><url><loc>https://legacy.example/</loc></url><url><loc>https://legacy.example/about</loc></url></urlset>');
	assert.equal(urlset.kind, "urlset");
	assert.deepEqual(urlset.locs, ["https://legacy.example/", "https://legacy.example/about"]);
	assert.deepEqual(compareSitemapPaths(["/", "/about"], ["/about", "/"]), []);
	const diffs = compareSitemapPaths(["/", "/about", "/draft-post"], ["/", "/pricing"]);
	assert.equal(diffs.length, 1);
	assert.equal(diffs[0].field, "sitemap");
	assert.deepEqual(diffs[0].new.missingInNew, ["/about", "/draft-post"]);
	assert.deepEqual(diffs[0].new.extraInNew, ["/pricing"]);
});

test("parseRobotsTxt and compareRobots ignore comments and compare rules and sitemap paths", () => {
	const oldParsed = parseRobotsTxt("User-agent: *\nAllow: /\nDisallow: /admin # comment\nSitemap: https://legacy.example/sitemap.xml\n");
	assert.deepEqual(oldParsed.rules, [
		{ directive: "user-agent", value: "*" },
		{ directive: "allow", value: "/" },
		{ directive: "disallow", value: "/admin" },
	]);
	assert.deepEqual(oldParsed.sitemaps, ["https://legacy.example/sitemap.xml"]);
	const same = parseRobotsTxt("user-agent: *\nallow: /\ndisallow: /admin\nsitemap: https://site.weareheadless.site/sitemap.xml\n");
	assert.deepEqual(compareRobots(oldParsed, same, { oldOrigin: OLD, newOrigin: NEW }), []);
	const changed = parseRobotsTxt("user-agent: *\nallow: /\ndisallow: /admin\ndisallow: /api/\nsitemap: https://site.weareheadless.site/sitemap.xml\n");
	const diffs = compareRobots(oldParsed, changed, { oldOrigin: OLD, newOrigin: NEW });
	assert.deepEqual(diffs.map((diff) => diff.field), ["robots"]);
	const sitemapChanged = parseRobotsTxt("user-agent: *\nallow: /\ndisallow: /admin\n");
	assert.deepEqual(compareRobots(oldParsed, sitemapChanged, { oldOrigin: OLD, newOrigin: NEW }).map((diff) => diff.field), ["robotsSitemap"]);
});

test("extractInternalLinks keeps internal page links and skips assets, fragments and admin", () => {
	const html = `<a href="/about">About</a><a href="/blog?x=1">Blog</a><a href="#top">Top</a>
		<a href="https://other.example/x">External</a><a href="mailto:a@b.example">Mail</a>
		<a href="/_next/static/app.js">Asset</a><a href="/api/media/file/a.jpg">Media</a>
		<a href="/admin">Admin</a><a href="/image.jpg">Image</a><a href="/about">About again</a>`;
	assert.deepEqual(extractInternalLinks(html, `${OLD}/`, OLD), ["/about", "/blog?x=1"]);
});

test("parseUrlsFileContent accepts text lines and JSON route lists", () => {
	assert.deepEqual(parseUrlsFileContent("# comment\n/\n/about\nhttps://oceanicvibes.com/blog\n/en/\n"), ["/", "/about", "/blog", "/en"]);
	assert.deepEqual(parseUrlsFileContent('[{"path":"/about/team"}, "/products"]'), ["/about/team", "/products"]);
	assert.deepEqual(parseUrlsFileContent('{"urls": ["/a/", "https://other.example/b?x=1"]}'), ["/a", "/b?x=1"]);
});

test("explainDiffs requires a matching path and field and records category", () => {
	const diffs = [
		{ field: "h1", kind: "design", old: "A", new: "B" },
		{ field: "og:image", kind: "structural", old: "a", new: "b" },
		{ field: "title", kind: "structural", old: "a", new: "b" },
	];
	const explanations = [
		{ path: "/about", field: "h1", category: "design", reason: "generic front heading" },
		{ path: "*", field: "og", category: "legacy-defect", reason: "legacy localhost og image" },
	];
	const explained = explainDiffs(diffs, "/about", explanations);
	assert.equal(explained[0].explained, true);
	assert.equal(explained[0].explanation.category, "design");
	assert.equal(explained[0].explanation.reason, "generic front heading");
	assert.equal(explained[1].explained, true);
	assert.equal(explained[1].explanation.category, "legacy-defect");
	assert.equal(explained[2].explained, false);
	assert.equal(explainDiffs(diffs, "/other", explanations).filter((diff) => diff.explained).length, 1);
	assert.equal(explainDiffs(diffs, "/about/team", [{ path: "/about/*", field: "h1", reason: "x" }])[0].explained, true);
	assert.equal(explainDiffs(diffs, "/about", [{ path: "*", field: "*", reason: " " }])[0].explained, false);
});

test("switch gate accepts exact platform and legacy-defect explanations for structural diffs", () => {
	const diffs = [
		{ path: "/about", field: "canonical", kind: "structural", old: null, new: "/about" },
		{ path: "/about", field: "og:image", kind: "structural", old: "http://localhost/x", new: "/media/x.jpg" },
	];
	const explanations = [
		{ path: "/about", field: "canonical", category: "platform", reason: "new front adds canonical" },
		{ path: "/about", field: "og:image", category: "legacy-defect", reason: "legacy image pointed at localhost" },
	];
	const explained = diffs.map((diff) => ({ path: diff.path, ...explainDiffs([diff], diff.path, explanations, "switch")[0] }));
	assert.equal(explained.every((diff) => diff.explained), true);
	assert.deepEqual(checkGate("switch", explained, explanations), { mode: "switch", ok: true, failures: [] });
});

test("switch gate rejects design/front-repo categories, wildcard paths and design/main-content diffs", () => {
	const diffs = [
		{ path: "/about", field: "title", kind: "structural", old: "Old", new: "New" },
		{ path: "/about", field: "canonical", kind: "structural", old: null, new: "/about" },
		{ path: "/about", field: "h1", kind: "design", old: ["Old"], new: ["New"] },
		{ path: "/about", field: "mainText", kind: "design", old: "One", new: "Two" },
	];
	const explanations = [
		{ path: "/about", field: "title", category: "design", reason: "generic front title" },
		{ path: "*", field: "canonical", category: "platform", reason: "wildcard is invalid for a switch" },
		{ path: "/about", field: "h1", category: "platform", reason: "even an allowed category cannot explain a design diff" },
		{ path: "/about", field: "mainText", category: "legacy-defect", reason: "main content must still match" },
		{ path: "/about", field: "title", category: "front-repo", reason: "front repo explanation does not count" },
	];
	const explained = diffs.map((diff) => ({ path: diff.path, ...explainDiffs([diff], diff.path, explanations, "switch")[0] }));
	// Only the h1 and mainText entries matched (both disallowed diff kinds); title stays unexplained
	// and the wildcard canonical entry was ignored before matching.
	assert.equal(explained[0].explained, false);
	assert.equal(explained[1].explained, false);
	assert.equal(explained[2].explained, true);
	assert.equal(explained[3].explained, true);
	const gate = checkGate("switch", explained, explanations);
	assert.equal(gate.ok, false);
	const codes = gate.failures.map((failure) => failure.code);
	assert.ok(codes.includes("wildcard-explanation"));
	assert.ok(codes.includes("unexplained"));
	assert.ok(codes.includes("design-diff"));
	assert.ok(codes.includes("main-text-diff"));
	// A structural diff wrongly marked explained with a front-repo category is also rejected.
	const badCategory = checkGate("switch", [{ path: "/about", field: "title", kind: "structural", explained: true, explanation: { reason: "x", category: "front-repo" } }], []);
	assert.equal(badCategory.ok, false);
	assert.equal(badCategory.failures[0].code, "disallowed-explanation-category");
});

test("proof gate keeps accepting wildcard design explanations; switch gate requires matching main content", () => {
	const diffs = [{ field: "mainText", kind: "design", old: "a", new: "b" }];
	const explanations = [{ path: "*", field: "mainText", category: "design", reason: "generic prism front" }];
	const proof = explainDiffs(diffs, "/about", explanations, "proof");
	assert.equal(proof[0].explained, true);
	assert.equal(checkGate("proof", [{ path: "/about", ...proof[0] }], explanations).ok, true);

	const oldFacts = extractPageFacts(pageHtml({ chrome: "<nav>Old nav</nav><footer>Old footer</footer>", main: "<p>Same body.</p>" }), `${OLD}/about`);
	const sameMain = extractPageFacts(pageHtml({ chrome: "<nav>New nav</nav><footer>New footer</footer>", main: "<p>Same body.</p>" }), `${NEW}/about`);
	assert.deepEqual(comparePageFacts(oldFacts, sameMain, { oldOrigin: OLD, newOrigin: NEW }), []);
	const changedMain = extractPageFacts(pageHtml({ main: "<p>Different body.</p>" }), `${NEW}/about`);
	const contentDiffs = comparePageFacts(oldFacts, changedMain, { oldOrigin: OLD, newOrigin: NEW });
	assert.deepEqual(contentDiffs.map((diff) => diff.field), ["mainText"]);
	const allowed = [{ path: "/about", field: "mainText", category: "platform", reason: "not allowed on main content" }];
	const explained = explainDiffs(contentDiffs, "/about", allowed, "switch");
	const gate = checkGate("switch", explained.map((diff) => ({ path: "/about", ...diff })), allowed);
	assert.equal(gate.ok, false);
	assert.equal(gate.failures[0].code, "main-text-diff");
});

test("parity CLI parses --gate proof by default and --gate switch; rejects other modes", () => {
	assert.equal(parseArgs(["--old", OLD, "--new", NEW]).gate, "proof");
	assert.equal(parseArgs(["--old", OLD, "--new", NEW, "--gate", "switch"]).gate, "switch");
	assert.throws(() => parseArgs(["--old", OLD, "--new", NEW, "--gate", "other"]), /--gate must be/);
});


test("extractPageFlows finds same-origin links, form actions and inline-script fetch/XHR endpoints", () => {
	const html = `<!doctype html><html><body>
		<a href="/booking/ha_booking_abc?locale=es&amp;stylesheet=/assets/style.css">Book</a>
		<a href="/about/">About</a><a href="#top">Top</a><a href="https://other.example/x">External</a>
		<a href="mailto:a@b.example">Mail</a><a href="/_next/static/app.js">Next asset</a>
		<form id="f" method="post" action="/api/helloada/forms/consulta-novia"><input name="x"></form>
		<form id="empty"></form>
		<form action="https://other.example/post"></form>
		<script src="/assets/site.js"></script>
		<script type="application/ld+json">{"url":"/not-a-flow"}</script>
		<script>
			fetch('/api/items?limit=2');
			fetch(\`/api/dynamic/\${id}\`);
			const xhr = new XMLHttpRequest(); xhr.open("POST", "/api/xhr");
			navigator.sendBeacon("/api/beacon");
			axios.post("/api/axios", { a: 1 });
			window.open("/not-a-request");
		</script>
	</body></html>`;
	const flows = extractPageFlows(html, `${OLD}/novias/`, OLD);
	const byKey = Object.fromEntries(flows.map((flow) => [`${flow.kind}:${flow.target}`, flow]));
	assert.deepEqual(Object.keys(byKey).sort(), [
		"form:/api/helloada/forms/consulta-novia",
		"form:/novias/",
		"link:/about/",
		"link:/booking/ha_booking_abc?locale=es&stylesheet=/assets/style.css",
		"script-fetch:/api/axios",
		"script-fetch:/api/beacon",
		"script-fetch:/api/items?limit=2",
		"script-xhr:/api/xhr",
	]);
	assert.equal(byKey["form:/api/helloada/forms/consulta-novia"].method, "post");
	assert.equal(byKey["script-xhr:/api/xhr"].method, "post");
});

test("compareFlow fails when a flow works on the old site and not the new one, and accepts equivalent status", () => {
	const origins = { oldOrigin: OLD, newOrigin: NEW };
	const unresolved = compareFlow(
		{ target: "/booking/ha_booking_abc?locale=es", kinds: ["link"], oldStatus: 200, newStatus: 404 },
		origins,
	);
	assert.equal(unresolved.field, "flow");
	assert.equal(unresolved.kind, "structural");
	assert.match(unresolved.note, /does not resolve on new site/);
	// The same POST-only endpoint returning 405 to a GET probe on both sides is resolved.
	assert.equal(compareFlow({ target: "/api/form", kinds: ["form"], oldStatus: 405, newStatus: 405 }, origins), null);
	// A dead link copied to the new site is still unresolved on the new site.
	assert.ok(compareFlow({ target: "/gone", kinds: ["link"], oldStatus: 404, newStatus: 404 }, origins));
	// A redirect keeps the same status and target.
	assert.equal(
		compareFlow(
			{
				target: "/old",
				kinds: ["link"],
				oldStatus: 301,
				newStatus: 301,
				oldLocation: `${OLD}/new`,
				newLocation: `${NEW}/new`,
			},
			origins,
		),
		null,
	);
	assert.ok(
		compareFlow(
			{
				target: "/old",
				kinds: ["link"],
				oldStatus: 301,
				newStatus: 301,
				oldLocation: `${OLD}/new`,
				newLocation: `${NEW}/elsewhere`,
			},
			origins,
		),
	);
	// A working new flow passes even when the legacy site had no such route.
	assert.equal(compareFlow({ target: "/new", kinds: ["link"], oldStatus: 404, newStatus: 200 }, origins), null);
});
