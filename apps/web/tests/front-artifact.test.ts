import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
async function build(files: { modules?: Record<string, string>; assets?: Record<string, string> } = {}) {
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

  it("refuses a contract it does not serve", async () => {
    const { dist } = await build();
    await expect(packageFront({ dist, contract: "content-v2" })).rejects.toThrow(/content-v2/);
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
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    await storeFront(store, packaged);
    expect(store.objects.has("current.json")).toBe(false);

    const promoting = memoryStore();
    await storeFront(promoting, packaged, { promote: true });
    expect(JSON.parse(new TextDecoder().decode(promoting.objects.get("current.json")))).toMatchObject({ front: packaged.version });
  });

  it("stores a front for one site and never promotes it", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    const store = memoryStore();
    const result = await storeFront(store, packaged, { site: "site-a" });
    expect(result).toMatchObject({ site: "site-a", promoted: false });
    expect(store.objects.has("current.json")).toBe(false);
  });

  it("refuses to promote a front stored for one site", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist });
    await expect(storeFront(memoryStore(), packaged, { promote: true, site: "site-a" })).rejects.toThrow(/never promotes/);
  });

  it("writes nothing when the same bytes are stored again", async () => {
    const { dist } = await build();
    const packaged = await packageFront({ dist, source });
    const store = memoryStore();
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
