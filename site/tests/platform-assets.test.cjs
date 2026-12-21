const assert = require("node:assert/strict");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");

const ROOT = join(__dirname, "..");

async function mod(name) {
	return import(pathToFileURL(join(ROOT, "src/lib", name)).href);
}

function fakeBucket() {
	const uploads = new Map();
	const created = [];
	let counter = 0;
	return {
		created,
		uploads,
		async createMultipartUpload(key) {
			const uploadId = `upload-${++counter}`;
			created.push({ key, uploadId });
			const upload = {
				uploadId,
				parts: [],
				aborted: false,
				completed: false,
				async uploadPart(partNumber, value) {
					const bytes = new Uint8Array(await new Response(value).arrayBuffer());
					const etag = `etag-${partNumber}-${bytes.byteLength}`;
					this.parts.push({ partNumber, etag, bytes });
					return { partNumber, etag };
				},
				async complete(parts) {
					this.completed = parts;
					return { size: this.parts.reduce((sum, part) => sum + part.bytes.byteLength, 0) };
				},
				async abort() {
					this.aborted = true;
				},
			};
			uploads.set(uploadId, upload);
			return upload;
		},
		resumeMultipartUpload(key, uploadId) {
			const upload = uploads.get(uploadId);
			if (!upload) throw new Error("missing");
			return upload;
		},
	};
}

const ID = "a".repeat(64);
const KEY = `assets/${ID}`;

test("multipart platform route streams parts and completes only blob keys", async () => {
	const { handlePlatformAssets } = await mod("platform-assets.ts");
	const bucket = fakeBucket();

	const create = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=create", { method: "POST", body: JSON.stringify({ key: KEY }) }),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(create.status, 200);
	const { uploadId } = await create.json();
	assert.ok(uploadId);

	const part = await handlePlatformAssets(
		new Request(`https://site.test/wh-site-assets/multipart?action=part&key=${KEY}&uploadId=${uploadId}&partNumber=1`, { method: "PUT", body: "hello world" }),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(part.status, 200);
	const partBody = await part.json();
	assert.equal(partBody.size, 11);
	assert.equal(partBody.etag, "etag-1-11");

	const complete = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=complete", {
			method: "POST",
			body: JSON.stringify({ key: KEY, uploadId, parts: [{ partNumber: 1, etag: partBody.etag }] }),
		}),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(complete.status, 200);
	assert.equal((await complete.json()).size, 11);
	assert.equal(bucket.uploads.get(uploadId).completed[0].partNumber, 1);

	const abortTarget = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=create", { method: "POST", body: JSON.stringify({ key: KEY }) }),
		bucket,
		"/wh-site-assets/multipart",
	);
	const abortId = (await abortTarget.json()).uploadId;
	const abort = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=abort", { method: "POST", body: JSON.stringify({ key: KEY, uploadId: abortId }) }),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(abort.status, 200);
	assert.equal(bucket.uploads.get(abortId).aborted, true);
});

test("multipart platform route accepts the long opaque R2 upload id", async () => {
	const { handlePlatformAssets } = await mod("platform-assets.ts");
	const base = fakeBucket();
	const longId = "u".repeat(343);
	const bucket = {
		...base,
		async createMultipartUpload(key) {
			const upload = await base.createMultipartUpload(key);
			base.uploads.delete(upload.uploadId);
			const long = { ...upload, uploadId: longId };
			base.uploads.set(longId, long);
			return long;
		},
	};
	const create = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=create", { method: "POST", body: JSON.stringify({ key: KEY }) }),
		bucket,
		"/wh-site-assets/multipart",
	);
	const { uploadId } = await create.json();
	assert.equal(uploadId, longId);
	const part = await handlePlatformAssets(
		new Request(`https://site.test/wh-site-assets/multipart?action=part&key=${KEY}&uploadId=${encodeURIComponent(uploadId)}&partNumber=1`, { method: "PUT", body: "hello" }),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(part.status, 200);
	const partBody = await part.json();
	const complete = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=complete", {
			method: "POST",
			body: JSON.stringify({ key: KEY, uploadId, parts: [{ partNumber: 1, etag: partBody.etag }] }),
		}),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(complete.status, 200);
});

test("multipart platform route refuses media keys, bad upload ids and invalid parts", async () => {
	const { handlePlatformAssets } = await mod("platform-assets.ts");
	const bucket = fakeBucket();
	for (const key of ["media/photo.png", "assets/abc", "assets/..%2f", "_sessions/x", `assets/${ID}/extra`]) {
		const response = await handlePlatformAssets(
			new Request("https://site.test/wh-site-assets/multipart?action=create", { method: "POST", body: JSON.stringify({ key }) }),
			bucket,
			"/wh-site-assets/multipart",
		);
		assert.equal(response.status, 400, key);
		assert.equal((await response.json()).error, "invalid_key");
	}
	const create = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=create", { method: "POST", body: JSON.stringify({ key: KEY }) }),
		bucket,
		"/wh-site-assets/multipart",
	);
	const { uploadId } = await create.json();
	const badPart = await handlePlatformAssets(
		new Request(`https://site.test/wh-site-assets/multipart?action=part&key=${KEY}&uploadId=${uploadId}&partNumber=0`, { method: "PUT", body: "x" }),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(badPart.status, 400);
	const badComplete = await handlePlatformAssets(
		new Request("https://site.test/wh-site-assets/multipart?action=complete", {
			method: "POST",
			body: JSON.stringify({ key: KEY, uploadId, parts: [{ partNumber: 1, etag: "" }] }),
		}),
		bucket,
		"/wh-site-assets/multipart",
	);
	assert.equal(badComplete.status, 400);
});

test("engine reads front-routes.json from a staged release when the static assets lack it", async () => {
	const { loadFrontRoutes } = await mod("front-routes.ts");
	const { blake3RawId } = await import(pathToFileURL(join(ROOT, "../packages/sites/src/staged-assets.ts")).href);
	const routes = JSON.stringify({ version: 1, routes: [{ path: "/", alternates: { en: "/en/" } }, { path: "/en/" }] });
	const bytes = new TextEncoder().encode(routes);
	const id = blake3RawId(bytes);
	const record = {
		version: "abcdefabcdef",
		manifest: { version: 1, entries: [{ path: "/_front/front-routes.json", id, scheme: "blake3-raw", size: bytes.byteLength, contentType: "application/json" }] },
	};
	const objects = new Map([
		["assets-releases/abcdefabcdef.json", new TextEncoder().encode(JSON.stringify(record))],
		[`assets/${id}`, bytes],
	]);
	const env = {
		FRONT_VERSION: "abcdefabcdef",
		ASSETS: { async fetch() { return new Response("not found", { status: 404 }); } },
		MEDIA: {
			async get(key) {
				const value = objects.get(key);
				return value ? { async text() { return new TextDecoder().decode(value); } } : null;
			},
		},
	};
	const parsed = await loadFrontRoutes(env, "https://site.test/sitemap.xml");
	assert.equal(parsed.routes.length, 2);
});

test("front-routes.json collections: declared URL shapes, defaults and validation", async () => {
	const { parseFrontRoutes, declaredCollection, declaredPattern, collectionRequirements, isCollectionPattern, addCollectionSitemapsToIndex } = await mod("front-routes.ts");

	// A manifest without `collections` parses exactly as before.
	assert.deepEqual(parseFrontRoutes({ version: 1, routes: [] }), { version: 1, routes: [] });

	const manifest = parseFrontRoutes({
		version: 1,
		routes: [{ path: "/" }],
		collections: { listings: { en: "/listings/{slug}", ES: "/propiedades/{slug}" }, places: { en: "/towns/{slug}" } },
	});
	assert.deepEqual(manifest.collections, {
		listings: { en: "/listings/{slug}", es: "/propiedades/{slug}" },
		places: { en: "/towns/{slug}" },
	});
	const listings = declaredCollection(manifest, "listings");
	assert.equal(declaredPattern(listings, "es", "en"), "/propiedades/{slug}", "the row's own locale wins");
	assert.equal(declaredPattern(listings, "fr", "en"), "/listings/{slug}", "an undeclared locale falls back to the default locale");
	assert.equal(declaredCollection(manifest, "products"), null);
	assert.equal(declaredPattern(declaredCollection(manifest, "products"), "en", "en"), null);

	// Patterns the front kit also rejects: no {slug}, a stray token, a trailing slash, a query or hash.
	for (const bad of ["/towns", "/towns/{name}", "/towns/{slug}/", "/towns/{slug}?x=1", "/towns/{slug}#top", "towns/{slug}", "//towns/{slug}", "/../towns/{slug}", "/towns/{slug"]) {
		assert.equal(isCollectionPattern(bad), false, bad);
	}
	for (const good of ["/towns/{slug}", "/{slug}", "/es/{id}/{slug}", "/blog/{year}/{slug}"]) {
		assert.equal(isCollectionPattern(good), true, good);
	}
	assert.equal(parseFrontRoutes({ version: 1, routes: [], collections: { listings: { en: "/listings" } } }), null);
	assert.equal(parseFrontRoutes({ version: 1, routes: [], collections: { "Bad Name": { en: "/x/{slug}" } } }), null);
	assert.equal(parseFrontRoutes({ version: 1, routes: [], collections: { listings: {} } }), null);

	// A collection may declare a publish requirement alongside its locale patterns.
	const required = parseFrontRoutes({
		version: 1,
		routes: [],
		collections: { listings: { en: "/listings/{slug}", require: ["cover", "price_from"] }, places: { en: "/towns/{slug}" } },
	});
	assert.deepEqual(required.collections.listings, { en: "/listings/{slug}", require: ["cover", "price_from"] });
	assert.equal(declaredPattern(declaredCollection(required, "listings"), "en", "en"), "/listings/{slug}");
	assert.deepEqual(collectionRequirements(required.collections.listings), ["cover", "price_from"]);
	assert.deepEqual(collectionRequirements(required.collections.places), []);
	assert.deepEqual(collectionRequirements(null), []);
	// An empty requirement is a valid list and filters nothing.
	assert.deepEqual(parseFrontRoutes({ version: 1, routes: [], collections: { listings: { en: "/listings/{slug}", require: [] } } }).collections.listings.require, []);
	// Malformed requirements make the manifest invalid (null), like the rest of the manifest.
	for (const bad of ["cover", [123], [""], ["Bad-Field"], [{ field: "cover" }], { field: "cover" }]) {
		assert.equal(
			parseFrontRoutes({ version: 1, routes: [], collections: { listings: { en: "/listings/{slug}", require: bad } } }),
			null,
			JSON.stringify(bad),
		);
	}
	assert.equal(parseFrontRoutes({ version: 1, routes: [], collections: { listings: { require: ["cover"] } } }), null, "require alone declares no locale");

	// The index stays byte-identical with nothing to add and never lists a URL twice.
	const index = '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <sitemap>\n    <loc>https://site.test/sitemap-products.xml</loc>\n  </sitemap>\n</sitemapindex>\n';
	assert.equal(addCollectionSitemapsToIndex(index, "https://site.test", []), index);
	assert.equal(
		addCollectionSitemapsToIndex(index, "https://site.test", [{ collection: "products", page: 1, lastmod: "2026-12-01T00:00:00.000Z" }]),
		index,
		"a collection EmDash already lists is left alone",
	);
	const added = addCollectionSitemapsToIndex(index, "https://site.test", [
		{ collection: "places", page: 1, lastmod: "2026-12-01T00:00:00.000Z" },
		{ collection: "listings", page: 2, lastmod: "2026-12-02T00:00:00.000Z" },
	]);
	assert.match(added, /<loc>https:\/\/site\.test\/sitemap-places\.xml<\/loc>/);
	assert.match(added, /<loc>https:\/\/site\.test\/sitemap-listings-2\.xml<\/loc>/);
	assert.match(added, /<lastmod>2026-12-02T00:00:00\.000Z<\/lastmod>/);
	assert.ok(added.indexOf("sitemap-places.xml") > added.indexOf("sitemap-products.xml"), "declared entries follow EmDash's list");
	// The output stays a single well-formed index.
	assert.equal((added.match(/<sitemapindex\b/g) ?? []).length, 1);
	assert.equal((added.match(/<\/sitemapindex>/g) ?? []).length, 1);
});
