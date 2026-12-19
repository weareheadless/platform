import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  packageFront,
  storeFront,
  validateFrontArtifact,
  type FrontObjectStore,
  type PackagedFront,
} from "@platform/sites";
import { frontFingerprint } from "@platform/sites";

/**
 * A front build as an artifact, and the store that keeps it.
 *
 * The release path used to read `front/dist` and write it straight to the bucket, so a build
 * that was not a front — an engine module, a path that climbs out, a development content reader —
 * could be stored and then shipped to every site created from it. These tests hold the refusals,
 * the immutability of a stored version, and the rule that storing for one site never makes it the
 * default.
 */

const FRONT_ENTRY = "export default { fetch() { return new Response('ok'); } };\n";

/** A build directory with the two halves a front has: server modules and `_front/` static files. */
async function build(files: { modules?: Record<string, string>; assets?: Record<string, string>; contract?: string | null; siteStandard?: number | null } = {}) {
  const root = await mkdtemp(join(tmpdir(), "wh-front-"));
  const dist = join(root, "dist");
  const modules = files.modules ?? { "entry.mjs": FRONT_ENTRY };
  for (const [name, source] of Object.entries(modules)) {
    const path = join(dist, "server", name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, source);
  }
  const assets = files.assets ?? { "app.css": ".a{color:red}\n" };
  for (const [name, body] of Object.entries(assets)) {
    const path = join(dist, "client", "_front", name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, body);
  }
  await mkdir(dist, { recursive: true });
  // What front/astro.config.mjs writes from package.json: the build's own contract and standard declarations.
  if (files.contract !== null) await writeFile(join(dist, "content-contract.txt"), `${files.contract ?? "content-v1"}\n`);
  if (files.siteStandard !== null) await writeFile(join(dist, "site-standard.txt"), `${files.siteStandard ?? 1}\n`);
  return { dist, root };
}

/** An object store in memory: what R2 does for the two objects a front is made of. */
function memoryStore(): FrontObjectStore & { written: string[]; objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const written: string[] = [];
  return {
    objects,
    written,
    async get(key) {
      return objects.get(key) ?? null;
    },
    async put(key, body) {
      written.push(key);
      objects.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body);
    },
  };
}

const source = { repo: "weareheadless/site-fixture", sha: "a".repeat(40), tree: "b".repeat(40) };

const encoder = new TextEncoder();
const gzip = (text: string) => new Uint8Array(gzipSync(Buffer.from(text, "utf8")));

/**
 * A store that already holds a complete, compatible pair: current.json names an engine, and that
 * engine's release has its manifest (with the contracts it serves) and its modules. Promotion is
 * only allowed against a pair like this; a store with no engine, or a partial release, is refused.
 */
function completeStore({
  engine = "engine-a",
  contracts = ["content-v1"],
  front = "older",
}: { engine?: string; contracts?: string[]; front?: string } = {}) {
  const store = memoryStore();
  const set = (key: string, value: string) => store.objects.set(key, encoder.encode(value));
  set("current.json", JSON.stringify({ version: engine, front }));
  set(`releases/${engine}/manifest.json`, JSON.stringify({ version: engine, contracts }));
  store.objects.set(
    `releases/${engine}/modules.json.gz`,
    gzip(JSON.stringify({ "engine/index.mjs": "export default { fetch() {} };\n" })),
  );
  return store;
}

describe("a build is packaged only when it is a front", () => {
  it("names the artifact by the fingerprint of its bytes", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    expect(packaged.version).toBe(await frontFingerprint(packaged.modules, packaged.assets));
    expect(Object.keys(packaged.modules)).toEqual(["front/entry.mjs"]);
    expect(packaged.manifest.contract).toBe("content-v1");
  });

  it("records the source revision it was told about", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    expect(packaged.manifest.source).toEqual(source);
  });

  it("refuses a build with no entry module", async () => {
    const { dist } = await build({ modules: { "other.mjs": FRONT_ENTRY } });
    await expect(packageFront({ dist })).rejects.toThrow(/has no front\/entry\.mjs/);
  });

  it("refuses a module that is not under front/", async () => {
    const { dist } = await build();
    const modules = { "front/entry.mjs": FRONT_ENTRY, "../site/engine.mjs": "export {};" };
    await expect(packageFront({ dist, modules, assets: {} })).rejects.toThrow(/escapes the build directory|not under front\//);
  });

  it("refuses a development content reader in a production artifact", async () => {
    const { dist } = await build({ modules: { "entry.mjs": `// WH_DEV_FIXTURE_MARKER\n${FRONT_ENTRY}` } });
    await expect(packageFront({ dist })).rejects.toThrow(/development content reader/);
  });

  it("still packages an unmigrated front with no site standard that reads CMS page copy", async () => {
    // Sites not yet migrated keep reading pages/theme/code from the CMS until every owner has
    // pressed the standard front: without the standard marker their owner's press must not be
    // blocked (SITE_STANDARD_REQUIRED stays false until no live platform site runs one).
    const { dist } = await build({
      siteStandard: null,
      modules: { "entry.mjs": `const page = await getEmDashEntry("pages", "home");\n${FRONT_ENTRY}` },
    });
    await expect(packageFront({ dist })).resolves.toMatchObject({ version: expect.any(String) });
  });

  it("refuses a site-standard front that reads page copy, theme or code from the CMS", async () => {
    const { dist } = await build({
      siteStandard: 1,
      modules: { "entry.mjs": `const page = await getEmDashEntry("pages", "home");\n${FRONT_ENTRY}` },
    });
    await expect(packageFront({ dist })).rejects.toThrow(/reads page copy, design or code from the CMS/);
    for (const [collection, call] of [
      ["theme", `getEmDashCollection("theme")`],
      ["code", `v1("entry", { collection: "code", slug: "site" })`],
    ] as const) {
      const built = await build({ siteStandard: 1, modules: { "entry.mjs": `const value = await ${call};\n${FRONT_ENTRY}` } });
      await expect(packageFront({ dist: built.dist })).rejects.toThrow(/reads page copy, design or code from the CMS/);
    }
    // A collection read (products, posts, faqs, testimonials, listings) remains allowed.
    const allowed = await build({
      siteStandard: 1,
      modules: { "entry.mjs": `const items = await getEmDashCollection("products");\n${FRONT_ENTRY}` },
    });
    await expect(packageFront({ dist: allowed.dist })).resolves.toMatchObject({ version: expect.any(String) });
    // The caller cannot state a different standard than the build declared.
    await expect(packageFront({ dist, siteStandard: 2 })).rejects.toThrow(/declares site standard 1, but the caller passed 2/);
  });

  it("refuses a build that does not say which contract it reads", async () => {
    const { dist } = await build({ contract: null });
    await expect(packageFront({ dist })).rejects.toThrow(/does not say which content contract it reads/);
  });

  it("stores a build that declares content-v2, for an engine whose release serves it", async () => {
    const { dist } = await build({ contract: "content-v2" });
    const packaged = await packageFront({ dist, source });
    expect(packaged.manifest.contract).toBe("content-v2");
    const store = completeStore({ contracts: ["content-v1", "content-v2"] });
    await storeFront(store, packaged, { promote: true });
  });

  it("refuses a build that declares a contract this platform does not store", async () => {
    const { dist } = await build({ contract: "content-v9" });
    await expect(packageFront({ dist })).rejects.toThrow(/reads content contract content-v9/);
  });

  it("refuses an override that disagrees with the build's declaration", async () => {
    const { dist } = await build();
    await expect(packageFront({ dist, contract: "content-v2" })).rejects.toThrow(/declares content contract content-v1, but the caller passed content-v2/);
  });

  it("refuses an asset path that is not the front's own", async () => {
    const { dist } = await build();
    const modules = { "front/entry.mjs": FRONT_ENTRY };
    const asset = { hash: "h1", size: 1, contentType: "text/css", bytes: new Uint8Array([1]) };
    await expect(packageFront({ dist, modules, assets: { "/secret.txt": asset } })).rejects.toThrow(/not under \/_front\//);
    await expect(packageFront({ dist, modules, assets: { "/_front/../secret.txt": asset } })).rejects.toThrow(/escapes \/_front\//);
  });

  it("refuses two spellings of one asset path", async () => {
    const { dist } = await build();
    const modules = { "front/entry.mjs": FRONT_ENTRY };
    const assets = {
      "/_front/app.css": { hash: "h1", size: 1, contentType: "text/css", bytes: new Uint8Array([1]) },
      "/_front//app.css": { hash: "h2", size: 1, contentType: "text/css", bytes: new Uint8Array([1]) },
    };
    await expect(packageFront({ dist, modules, assets })).rejects.toThrow(/collides with/);
  });
});

describe("storing a front", () => {
  it("writes the modules, the manifest and the asset bytes", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    const result = await storeFront(store, packaged);
    expect(result).toMatchObject({ version: packaged.version, stored: true, promoted: false });
    expect(store.written).toContain(`fronts/${packaged.version}/modules.json.gz`);
    expect(store.written).toContain(`fronts/${packaged.version}/manifest.json`);
    const hash = Object.keys(packaged.assets)[0]!;
    expect(store.written).toContain(`assets/${packaged.assets[hash]!.hash}`);
  });

  it("never makes a front the default unless it is told to", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    await storeFront(store, packaged);
    expect(store.objects.has("current.json")).toBe(false);

    const promoting = completeStore();
    await storeFront(promoting, packaged, { promote: true });
    expect(JSON.parse(new TextDecoder().decode(promoting.objects.get("current.json")))).toMatchObject({
      version: "engine-a",
      front: packaged.version,
    });
  });

  it("stores an ordinary artifact without changing current.json, even in a complete compatible store", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    const before = new TextDecoder().decode(store.objects.get("current.json"));
    const result = await storeFront(store, packaged);
    expect(result).toMatchObject({ version: packaged.version, stored: true, promoted: false });
    expect(store.written).not.toContain("current.json");
    expect(new TextDecoder().decode(store.objects.get("current.json"))).toBe(before);
  });

  it("stores a front for one site and never promotes it", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    const result = await storeFront(store, packaged, { site: "site-a", provenance: source });
    expect(result).toMatchObject({ site: "site-a", promoted: false });
    expect(store.objects.has("current.json")).toBe(false);
    expect(store.written.some((key) => key.startsWith("fronts/"))).toBe(true);
  });

  it("never promotes when a site is given, even if promote is true", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    const before = new TextDecoder().decode(store.objects.get("current.json"));
    await expect(storeFront(store, packaged, { promote: true, site: "site-a" })).rejects.toThrow(/never promotes/);
    expect(store.written).toEqual([]);
    expect(new TextDecoder().decode(store.objects.get("current.json"))).toBe(before);
  });

  it("refuses to store a front for one site without the revision it came from", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await expect(storeFront(store, packaged, { site: "site-a" })).rejects.toThrow(/without saying which revision it was built from/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote a front without the revision it came from", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/promoted as the front new sites are created with without saying which revision/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote a front stored for one site", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    await expect(storeFront(memoryStore(), packaged, { promote: true, site: "site-a" })).rejects.toThrow(/never promotes/);
  });

  it("writes nothing when the same bytes are stored again", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    await storeFront(store, packaged, { promote: true });
    const writes = store.written.length;
    const again = await storeFront(store, packaged, { promote: true });
    expect(again.stored).toBe(false);
    expect(store.written.length).toBe(writes);
  });

  it("refuses different bytes under a version that is already stored", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await storeFront(store, packaged);
    const changed: PackagedFront = { ...packaged, modules: { ...packaged.modules, "front/entry.mjs": `${FRONT_ENTRY}// changed\n` } };
    await expect(storeFront(store, changed)).rejects.toThrow(/different bytes/);
  });

  it("refuses a provenance the stored bytes do not have", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    await storeFront(store, packaged);
    await expect(
      storeFront(store, packaged, { provenance: { repo: source.repo, sha: "c".repeat(40), tree: source.tree } }),
    ).rejects.toThrow(/refusing to store it under a provenance it does not have/);
  });

  it("refuses a manifest that differs only inside a nested asset entry", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    await storeFront(store, packaged);
    const path = Object.keys(packaged.assets)[0]!;
    const rewritten: PackagedFront = {
      ...packaged,
      manifest: { ...packaged.manifest, assets: { [path]: { ...packaged.assets[path]!, contentType: "text/plain" } } },
    };
    await expect(storeFront(store, rewritten)).rejects.toThrow(/already stored with a different manifest/);
  });

  it("refuses a manifest that differs only inside a design", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    await storeFront(store, packaged);
    const rewritten: PackagedFront = {
      ...packaged,
      manifest: {
        ...packaged.manifest,
        designs: { alpha: { name: "Alpha", tagline: "one", bestFor: [], ecommerce: false, pages: [], recipe: "" } },
      },
    };
    await expect(storeFront(store, rewritten)).rejects.toThrow(/already stored with a different manifest/);
  });

  it("refuses asset bytes that do not hash to the name they are stored under", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const path = Object.keys(packaged.assets)[0]!;
    const broken: PackagedFront = {
      ...packaged,
      assets: { [path]: { ...packaged.assets[path]!, bytes: new TextEncoder().encode(".a{color:blue}\n") } },
    };
    const store = memoryStore();
    await expect(storeFront(store, broken)).rejects.toThrow(/asset \/_front\/app\.css \(.*app\.css\) hashes to [0-9a-f]{32}, not the/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote a front the current engine does not serve", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore({ contracts: ["content-v2"] });
    const before = store.written.length;
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/engine-a serves content-v2/);
    expect(store.written.length).toBe(before);
  });

  it("refuses to promote under an engine that has no manifest", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore({ engine: "engine-b" });
    store.objects.delete("releases/engine-b/manifest.json");
    const before = store.written.length;
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/has no releases\/engine-b\/manifest\.json/);
    expect(store.written.length).toBe(before);
  });

  it("refuses to promote when current.json is missing and names no engine", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/current\.json is missing/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote when current.json names no engine", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    for (const content of ["{}", JSON.stringify({ front: "older" }), JSON.stringify({ version: "" })]) {
      const store = memoryStore();
      store.objects.set("current.json", encoder.encode(content));
      await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/names no engine/);
      expect(store.written).toEqual([]);
    }
  });

  it("refuses to promote when the named engine is not in the store", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
    store.objects.set("current.json", encoder.encode(JSON.stringify({ version: "engine-missing" })));
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/has no releases\/engine-missing\/manifest\.json/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote a partial engine release with no modules", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    store.objects.delete("releases/engine-a/modules.json.gz");
    const before = new TextDecoder().decode(store.objects.get("current.json"));
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/has no releases\/engine-a\/modules\.json\.gz/);
    expect(store.written).toEqual([]);
    expect(new TextDecoder().decode(store.objects.get("current.json"))).toBe(before);
  });

  it("refuses to promote when the engine manifest names another version", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    store.objects.set(
      "releases/engine-a/manifest.json",
      encoder.encode(JSON.stringify({ version: "engine-other", contracts: ["content-v1"] })),
    );
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/manifest\.json names engine "engine-other"/);
    expect(store.written).toEqual([]);
  });

  it("refuses to promote a front whose stored release is incomplete", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = completeStore();
    const basePut = store.put.bind(store);
    // Simulate a store that fails to persist the front's modules object.
    store.put = async (key, body, contentType) => {
      if (key === `fronts/${packaged.version}/modules.json.gz`) return;
      return basePut(key, body, contentType);
    };
    const before = new TextDecoder().decode(store.objects.get("current.json"));
    await expect(storeFront(store, packaged, { promote: true })).rejects.toThrow(/modules\.json\.gz is missing from the store/);
    expect(new TextDecoder().decode(store.objects.get("current.json"))).toBe(before);
  });

  it("refuses a front whose modules are stored but whose manifest is not", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await store.put(`fronts/${packaged.version}/modules.json.gz`, new TextEncoder().encode("half-written"), "application/gzip");
    const before = store.written.length;
    await expect(storeFront(store, packaged)).rejects.toThrow(/modules stored but no manifest/);
    expect(store.written.length).toBe(before);
  });

  it("refuses a front whose manifest is stored but whose modules are not", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await store.put(`fronts/${packaged.version}/manifest.json`, encoder.encode(JSON.stringify(packaged.manifest)), "application/json");
    const before = store.written.length;
    await expect(storeFront(store, packaged)).rejects.toThrow(/manifest stored but no modules/);
    expect(store.written.length).toBe(before);
  });
});

describe("proving an artifact is the approved one", () => {
  it("accepts an artifact built from the approved revision", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    await expect(validateFrontArtifact({ manifest: packaged.manifest, modules: packaged.modules }, source)).resolves.toBe(packaged.version);
  });

  it("refuses one whose commit or tree is not the approved one", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const artifact = { manifest: packaged.manifest, modules: packaged.modules };
    await expect(validateFrontArtifact(artifact, { ...source, sha: "c".repeat(40) })).rejects.toThrow(/built from sha/);
    await expect(validateFrontArtifact(artifact, { ...source, tree: "d".repeat(40) })).rejects.toThrow(/built from tree/);
    await expect(validateFrontArtifact(artifact, { ...source, repo: "weareheadless/other" })).rejects.toThrow(/built from repo/);
  });

  it("refuses an artifact that does not say where it came from", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    await expect(validateFrontArtifact({ manifest: packaged.manifest, modules: packaged.modules }, source)).rejects.toThrow(/no build provenance/);
  });

  it("refuses bytes that do not match the version they claim", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const tampered = { ...packaged.modules, "front/entry.mjs": `${FRONT_ENTRY}// tampered\n` };
    await expect(validateFrontArtifact({ manifest: packaged.manifest, modules: tampered }, source)).rejects.toThrow(/does not match its bytes/);
  });
});
