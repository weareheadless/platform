import { afterEach, describe, expect, it } from "vitest";

import {
  destinationAuthorised,
  type DestinationArtifact,
  type DestinationTarget,
  type DestinationWriteResult,
} from "@/lib/content-destinations";
import { wixContentDestination, wixDestinationFor, type WixDestinationMapping } from "@/lib/wix-content-destination";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubRequest } from "./fixtures/http-stub";
import { sealSecret } from "@/lib/sites";

/**
 * The real Wix Headless CMS destination, against a local stub that answers the recorded Wix Data
 * shapes. No request leaves 127.0.0.1: `wixApiAt` is pointed at the stub, and the same
 * `client_credentials` token flow runs against it.
 *
 * The stub is a small CMS: collections with fields and plugins, live and drafts stores, and the
 * four write routes (insert, patch, create-draft, publish-draft / publish). It records every
 * request so a refusal can be proven to have made no write at all.
 */

type StubField = { key: string; type: string; required?: boolean; readOnly?: boolean; systemField?: boolean };
type StubPlugin = { type: string; draftItemsOptions?: { draftsCollectionId?: string } };
type StubCollection = { id: string; revision?: number; fields: StubField[]; plugins?: StubPlugin[] };

type Cms = {
  stub: Stub;
  seedLive: (collection: string, id: string, data: Record<string, unknown>) => void;
  live: (collection: string, id: string) => Record<string, unknown> | undefined;
  draft: (collection: string, id: string) => Record<string, unknown> | undefined;
  writes: () => StubRequest[];
  close: () => Promise<void>;
};

const open: Cms[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((cms) => cms.close()));
});

function isWrite(request: StubRequest): boolean {
  if (request.pathname.startsWith("/oauth2/")) return false;
  return request.method === "POST" || request.method === "PATCH" || request.method === "PUT" || request.method === "DELETE";
}

async function startCms(collections: StubCollection[], options: { forbidden?: string[] } = {}): Promise<Cms> {
  const live = new Map<string, Map<string, Record<string, unknown>>>();
  const drafts = new Map<string, Map<string, Record<string, unknown>>>();
  for (const collection of collections) {
    live.set(collection.id, new Map());
    drafts.set(collection.id, new Map());
  }

  const draftsFor = new Map<string, string>();
  const draftsIds = new Set<string>();
  for (const collection of collections) {
    const plugin = collection.plugins?.find((candidate) => candidate.type === "DRAFT_ITEMS");
    if (!plugin) continue;
    const id = plugin.draftItemsOptions?.draftsCollectionId ?? `${collection.id}__drafts`;
    draftsFor.set(collection.id, id);
    draftsIds.add(id);
    if (!live.has(id)) live.set(id, new Map());
    if (!drafts.has(id)) drafts.set(id, new Map());
  }

  const store = (collection: string): Map<string, Record<string, unknown>> =>
    draftsIds.has(collection) ? drafts.get(collection)! : live.get(collection)!;
  let counter = 0;
  let tick = 0;
  const nextDate = (): { $date: string } => ({
    $date: new Date(Date.UTC(2026, 0, 1, 0, 0, ++tick)).toISOString(),
  });
  const forbidden = new Set(options.forbidden ?? []);
  const collectionOf = (id: string) => collections.find((collection) => collection.id === id);

  const stub = await startStub((request) => {
    const { method, pathname } = request;

    if (method === "POST" && pathname === "/oauth2/token") {
      return { json: { access_token: "stub-token", expires_in: 14_400 } };
    }

    if (method === "GET" && pathname.startsWith("/wix-data/v2/collections/")) {
      const id = decodeURIComponent(pathname.slice("/wix-data/v2/collections/".length));
      if (forbidden.has(id)) return { status: 403, json: { message: "forbidden" } };
      const collection = collectionOf(id);
      if (!collection) return { status: 404, json: { message: "collection not found" } };
      return {
        json: {
          collection: {
            id,
            revision: collection.revision ?? 1,
            displayName: id,
            displayField: "title",
            fields: collection.fields.map((field) => ({
              key: field.key,
              displayName: field.key,
              type: field.type,
              required: Boolean(field.required),
              readOnly: Boolean(field.readOnly),
              immutable: false,
              systemField: Boolean(field.systemField),
            })),
            plugins: collection.plugins ?? [],
          },
        },
      };
    }

    if (method === "GET" && pathname.startsWith("/wix-data/v2/items/")) {
      const id = decodeURIComponent(pathname.slice("/wix-data/v2/items/".length));
      const collection = request.query.get("dataCollectionId") ?? "";
      const data = store(collection).get(id);
      if (!data) return { status: 404, json: { details: { applicationError: { code: "ITEM_NOT_FOUND" } } } };
      return { json: { dataItem: { id, dataCollectionId: collection, data } } };
    }

    const body = (request.body ?? {}) as {
      dataCollectionId?: string;
      dataItem?: { id?: string; data?: Record<string, unknown> };
      dataItemId?: string;
    };
    const collectionId = String(body.dataCollectionId ?? "");

    if (method === "POST" && pathname === "/wix-data/v2/items") {
      const id = `item-${++counter}`;
      const data = { ...(body.dataItem?.data ?? {}), _updatedDate: nextDate() };
      store(collectionId).set(id, data);
      return { status: 201, json: { dataItem: { id, dataCollectionId: collectionId, data } } };
    }

    if (method === "PATCH" && pathname.startsWith("/wix-data/v2/items/")) {
      const id = decodeURIComponent(pathname.slice("/wix-data/v2/items/".length));
      /* The live API's patch is a list of field modifications, not a data payload: an empty
         `patch` is refused outright, and each entry names its action and puts the new value in
         that action's options. A stub that accepted `dataItem` here let a broken client pass. */
      const modifications = ((body as Record<string, any>).patch as Record<string, unknown> | undefined)?.fieldModifications;
      if (!Array.isArray(modifications) || modifications.length === 0) {
        return { status: 400, json: { message: "WDE0080: Validation failed", details: { validationError: { fieldViolations: [{ field: "patch.fieldModifications", description: "fieldModifications has size 0, expected 1 or more" }] } } } };
      }
      const data = { ...(store(collectionId).get(id) ?? {}) };
      for (const modification of modifications as Record<string, any>[]) {
        if (modification?.action !== "SET_FIELD") return { status: 400, json: { message: "WDE0080: Validation failed", details: { validationError: { fieldViolations: [{ field: "patch.fieldModifications[0].action", description: "action and the corresponding set_field_options field must be passed together" }] } } } };
        data[String(modification.fieldPath)] = modification.setFieldOptions?.value;
      }
      data._updatedDate = nextDate();
      store(collectionId).set(id, data);
      return { json: { dataItem: { id, dataCollectionId: collectionId, data } } };
    }

    if (method === "POST" && pathname === "/wix-data/v2/items/create-draft") {
      const id = String(body.dataItemId ?? "");
      const draftsCollection = draftsFor.get(collectionId);
      const source = live.get(collectionId)?.get(id);
      if (!draftsCollection || !source) return { status: 404, json: { message: "no live item to draft" } };
      const data = { ...source, _updatedDate: nextDate() };
      drafts.get(draftsCollection)!.set(id, data);
      return { json: { dataItem: { id, dataCollectionId: draftsCollection, data } } };
    }

    if (method === "POST" && pathname === "/wix-data/v2/items/publish-draft") {
      const id = String(body.dataItemId ?? "");
      const draftsCollection = draftsFor.get(collectionId);
      const data = draftsCollection ? drafts.get(draftsCollection)?.get(id) : undefined;
      if (!data) return { status: 404, json: { message: "no draft to publish" } };
      const publishedData = { ...data, _updatedDate: nextDate() };
      live.get(collectionId)!.set(id, publishedData);
      drafts.get(draftsCollection!)!.delete(id);
      return { json: { dataItem: { id, dataCollectionId: collectionId, data: publishedData } } };
    }

    if (method === "POST" && pathname === "/wix-data/v2/items/publish") {
      const id = String(body.dataItemId ?? "");
      const item = live.get(collectionId)?.get(id);
      if (!item) return { status: 404, json: { message: "no item to publish" } };
      const published = { ...item, _published: true, _updatedDate: nextDate() };
      live.get(collectionId)!.set(id, published);
      return { json: { dataItem: { id, dataCollectionId: collectionId, data: published } } };
    }

    return { status: 500, json: { message: `unexpected ${method} ${pathname}` } };
  });

  const cms: Cms = {
    stub,
    seedLive: (collection, id, data) => {
      store(collection).set(id, data);
    },
    live: (collection, id) => live.get(collection)?.get(id),
    draft: (collection, id) => drafts.get(collection)?.get(id),
    writes: () => stub.requests.filter(isWrite),
    close: () => stub.close(),
  };
  open.push(cms);
  return cms;
}

let clientSeq = 0;

function adapter(cms: Cms, mapping: Partial<WixDestinationMapping> = {}) {
  clientSeq += 1;
  return wixContentDestination({
    mapping: {
      siteId: "site-1",
      siteRef: "project-1",
      collectionId: "News",
      draftsCollectionId: null,
      visibilitySlot: null,
      domain: "https://fixture.invalid",
      ...mapping,
    },
    credential: { clientId: `client-${clientSeq}`, clientSecret: "fixture-secret", siteRef: "project-1" },
    baseUrl: cms.stub.url,
  });
}

function target(overrides: Partial<DestinationTarget> = {}): DestinationTarget {
  return { reference: "site-1", collection: "News", entryId: null, baseRevision: null, ...overrides };
}

function entry(fields: { slot: string; value: string }[], overrides: Partial<DestinationArtifact> = {}): DestinationArtifact {
  return {
    title: "A winter menu",
    body: "Soup is on the winter menu.",
    locale: "en",
    locales: [
      { locale: "en", title: "A winter menu", body: "Soup is on the winter menu." },
      { locale: "es", title: "Un menú de invierno", body: "La sopa está en el menú de invierno." },
    ],
    hash: "sha256:artifact",
    fields,
    ...overrides,
  };
}

function written(result: DestinationWriteResult): Extract<DestinationWriteResult, { state: "written" }> {
  if (result.state !== "written") throw new Error(`expected written, got ${result.state}: ${"code" in result ? result.code : ""}`);
  return result;
}

const TITLE_AND_SLUG = [
  { slot: "title", value: "A winter menu" },
  { slot: "slug", value: "winter-menu" },
  { slot: "body", value: "Soup is on the winter menu." },
];

const NEWS_FIELDS: StubField[] = [
  { key: "title", type: "TEXT", required: true },
  { key: "slug", type: "SLUG", required: true },
  { key: "body", type: "RICH_TEXT" },
  // Real collections list these in `fields[]` with `systemField: true`; they are not content.
  { key: "_id", type: "TEXT", systemField: true },
  { key: "_updatedDate", type: "DATETIME", systemField: true },
];

describe("resolve", () => {
  it("reads a collection's schema and reports a plain collection honestly", async () => {
    const cms = await startCms([{ id: "News", revision: 3, fields: NEWS_FIELDS }]);
    const destination = adapter(cms);

    const resolved = await destination.resolve(target(), "collection_entry");
    expect(resolved.state).toBe("ready");
    if (resolved.state !== "ready") return;
    expect(resolved.capabilities).toEqual({
      draft: false,
      update: true,
      publish: true,
      readback: true,
      revalidate: false,
      rollback: false,
    });
    expect(resolved.schema).toEqual({
      schemaId: "News",
      schemaRevision: "3",
      slots: [
        { slot: "title", type: "TEXT", required: true, readOnly: false },
        { slot: "slug", type: "SLUG", required: true, readOnly: false },
        { slot: "body", type: "RICH_TEXT", required: false, readOnly: false },
      ],
    });
    expect(resolved.entry).toBeNull();
    // The token and one schema read: resolve writes nothing.
    expect(cms.stub.paths()).toEqual(["/oauth2/token", "/wix-data/v2/collections/News"]);
    expect(cms.writes()).toEqual([]);
  });

  it("reads the draft plugin and an update target's real revision", async () => {
    const cms = await startCms([
      {
        id: "News",
        revision: 4,
        fields: NEWS_FIELDS,
        plugins: [{ type: "DRAFT_ITEMS", draftItemsOptions: { draftsCollectionId: "News__drafts" } }],
      },
    ]);
    cms.seedLive("News", "entry-1", {
      title: "Old title",
      slug: "old-title",
      _updatedDate: { $date: "2026-05-01T10:00:00.000Z" },
    });
    const destination = adapter(cms);

    const resolved = await destination.resolve(target({ entryId: "entry-1", baseRevision: "2026-05-01T10:00:00.000Z" }), "collection_entry");
    expect(resolved.state).toBe("ready");
    if (resolved.state !== "ready") return;
    expect(resolved.capabilities.draft).toBe(true);
    expect(resolved.entry).toEqual({ id: "entry-1", revision: "2026-05-01T10:00:00.000Z" });
  });

  it("refuses a content kind a CMS collection cannot hold", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const resolved = await adapter(cms).resolve(target(), "article");
    expect(resolved).toMatchObject({ state: "schema_unsupported", code: "destination_kind_unsupported" });
    expect(cms.stub.requests).toEqual([]);
  });

  it("refuses required slots a text entry cannot fill, naming each slot", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: [
          { key: "title", type: "TEXT", required: true },
          { key: "hero", type: "IMAGE", required: true },
          { key: "gallery", type: "MULTI_REFERENCE", required: true },
          { key: "optionalImage", type: "IMAGE" },
        ],
      },
    ]);
    const resolved = await adapter(cms).resolve(target(), "collection_entry");
    expect(resolved.state).toBe("schema_unsupported");
    if (resolved.state !== "schema_unsupported") return;
    expect(resolved.code).toBe("destination_schema_unsupported");
    expect(resolved.detail).toContain("hero (IMAGE)");
    expect(resolved.detail).toContain("gallery (MULTI_REFERENCE)");
    expect(resolved.detail).not.toContain("optionalImage");
  });

  it("holds setup_required when the collection is missing or unreadable", async () => {
    const missing = await startCms([]);
    expect(await adapter(missing).resolve(target(), "collection_entry")).toMatchObject({
      state: "setup_required",
      code: "destination_setup_required",
    });

    const forbidden = await startCms([{ id: "News", fields: NEWS_FIELDS }], { forbidden: ["News"] });
    expect(await adapter(forbidden).resolve(target(), "collection_entry")).toMatchObject({
      state: "setup_required",
      code: "destination_setup_required",
    });
  });

  it("holds before any call when the mapping names no collection", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const destination = adapter(cms, { collectionId: null });
    const noCollection = target({ collection: null });

    expect(await destination.resolve(noCollection, "collection_entry")).toMatchObject({
      state: "setup_required",
      code: "destination_not_mapped",
    });
    expect(await destination.write({ target: noCollection, artifact: entry(TITLE_AND_SLUG), kind: "collection_entry", operationKey: "op-1", expectedBaseRevision: null, action: "publish" })).toMatchObject({
      state: "unsupported",
      code: "destination_not_mapped",
    });
    expect(await destination.read({ target: noCollection, entryId: "entry-1" })).toMatchObject({
      state: "failed",
      code: "destination_not_mapped",
    });
    expect(cms.stub.requests).toEqual([]);
  });
});

describe("writing a collection entry", () => {
  it("creates a live item and returns its Wix timestamp", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const result = written(
      await adapter(cms).write({
        target: target(),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-create",
        expectedBaseRevision: null,
        action: "publish",
      }),
    );

    expect(result.live).toBe(true);
    expect(result.entryId).toBe("item-1");
    expect(result.revision).toBe("2026-01-01T00:00:01.000Z");
    expect(cms.live("News", "item-1")).toMatchObject({ title: "A winter menu", slug: "winter-menu" });
  });

  it("updates an item when the base revision still agrees", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    cms.seedLive("News", "entry-1", {
      title: "Old title",
      slug: "old-title",
      _updatedDate: { $date: "2026-05-01T10:00:00.000Z" },
    });

    const result = written(
      await adapter(cms).write({
        target: target({ entryId: "entry-1", baseRevision: "2026-05-01T10:00:00.000Z" }),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-update",
        expectedBaseRevision: "2026-05-01T10:00:00.000Z",
        action: "publish",
      }),
    );

    expect(result.entryId).toBe("entry-1");
    expect(result.live).toBe(true);
    const stored = cms.live("News", "entry-1")!;
    expect(stored.title).toBe("A winter menu");
    expect(stored.slug).toBe("winter-menu");

    /* The update went out as Wix accepts it: one field modification per field, with the new
       value in the action's options. A `dataItem` payload is refused by the live API, so a
       client that regresses to one must fail here rather than look right. */
    const patch = cms.writes().find((request) => request.method === "PATCH")!;
    const modifications = (patch.body as any).patch.fieldModifications as { fieldPath: string; action: string; setFieldOptions: { value: unknown } }[];
    expect(modifications.map((modification) => modification.fieldPath).sort()).toEqual(["body", "slug", "title"]);
    expect(modifications.every((modification) => modification.action === "SET_FIELD")).toBe(true);
    expect(modifications.find((modification) => modification.fieldPath === "title")!.setFieldOptions.value).toBe("A winter menu");
  });

  it("is a conflict, and writes nothing, when the item changed since the draft", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    cms.seedLive("News", "entry-1", {
      title: "The owner's edit",
      slug: "owner-edit",
      _updatedDate: { $date: "2026-06-01T12:00:00.000Z" },
    });

    const result = await adapter(cms).write({
      target: target({ entryId: "entry-1", baseRevision: "2026-05-01T10:00:00.000Z" }),
      artifact: entry(TITLE_AND_SLUG),
      kind: "collection_entry",
      operationKey: "op-conflict",
      expectedBaseRevision: "2026-05-01T10:00:00.000Z",
      action: "publish",
    });

    expect(result).toMatchObject({ state: "conflict", code: "destination_revision_conflict" });
    expect(cms.writes()).toEqual([]);
    expect(cms.live("News", "entry-1")!.title).toBe("The owner's edit");
  });

  it("reads an entry back with its live state, fields and slug URL", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    cms.seedLive("News", "entry-1", {
      title: "A winter menu",
      slug: "winter-menu",
      body: "Soup is on.",
      _updatedDate: { $date: "2026-05-01T10:00:00.000Z" },
    });

    const read = await adapter(cms).read({ target: target(), entryId: "entry-1" });
    expect(read).toEqual({
      state: "ok",
      entryId: "entry-1",
      revision: "2026-05-01T10:00:00.000Z",
      live: true,
      url: "https://fixture.invalid/winter-menu",
      fields: { title: "A winter menu", slug: "winter-menu", body: "Soup is on." },
    });
    expect(await adapter(cms).read({ target: target(), entryId: "missing" })).toMatchObject({ state: "missing" });
  });
});

describe("draft surfaces", () => {
  it("refuses a draft action on a collection that can hold no unpublished delivery", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const result = await adapter(cms).write({
      target: target(),
      artifact: entry(TITLE_AND_SLUG),
      kind: "collection_entry",
      operationKey: "op-draft-refused",
      expectedBaseRevision: null,
      action: "draft",
    });

    expect(result).toMatchObject({ state: "unsupported", code: "destination_cannot_hold_draft" });
    expect(cms.writes()).toEqual([]);
  });

  it("writes a Draft Items delivery into the paired drafts collection", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: NEWS_FIELDS,
        plugins: [{ type: "DRAFT_ITEMS", draftItemsOptions: { draftsCollectionId: "News__drafts" } }],
      },
    ]);

    const result = written(
      await adapter(cms).write({
        target: target(),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-draft",
        expectedBaseRevision: null,
        action: "draft",
      }),
    );

    expect(result.live).toBe(false);
    expect(cms.live("News", result.entryId)).toBeUndefined();
    expect(cms.draft("News__drafts", result.entryId)).toMatchObject({ title: "A winter menu", slug: "winter-menu" });
    expect(cms.stub.paths()).not.toContain("/wix-data/v2/items/publish-draft");
  });

  it("publishes an existing draft with publish-draft against the published collection", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: NEWS_FIELDS,
        plugins: [{ type: "DRAFT_ITEMS", draftItemsOptions: { draftsCollectionId: "News__drafts" } }],
      },
    ]);
    cms.seedLive("News__drafts", "entry-1", {
      title: "A winter menu",
      slug: "winter-menu",
      _updatedDate: { $date: "2026-05-01T10:00:00.000Z" },
    });

    const result = written(
      await adapter(cms).write({
        target: target({ entryId: "entry-1", baseRevision: "2026-05-01T10:00:00.000Z" }),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-publish-draft",
        expectedBaseRevision: "2026-05-01T10:00:00.000Z",
        action: "publish",
      }),
    );

    expect(result.live).toBe(true);
    expect(cms.live("News", "entry-1")).toMatchObject({ title: "A winter menu" });
    expect(cms.draft("News__drafts", "entry-1")).toBeUndefined();
    const publish = cms.stub.requests.find((request) => request.pathname === "/wix-data/v2/items/publish-draft");
    expect(publish?.body).toMatchObject({ dataCollectionId: "News", dataItemId: "entry-1" });
  });

  it("drafts an edit to a live item with create-draft, then patches the draft", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: NEWS_FIELDS,
        plugins: [{ type: "DRAFT_ITEMS", draftItemsOptions: { draftsCollectionId: "News__drafts" } }],
      },
    ]);
    cms.seedLive("News", "entry-1", {
      title: "Live title",
      slug: "live-title",
      _updatedDate: { $date: "2026-05-01T10:00:00.000Z" },
    });

    const result = written(
      await adapter(cms).write({
        target: target({ entryId: "entry-1", baseRevision: "2026-05-01T10:00:00.000Z" }),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-edit-draft",
        expectedBaseRevision: "2026-05-01T10:00:00.000Z",
        action: "draft",
      }),
    );

    expect(result.live).toBe(false);
    expect(cms.stub.paths()).toContain("/wix-data/v2/items/create-draft");
    expect(cms.live("News", "entry-1")!.title).toBe("Live title");
    expect(cms.draft("News__drafts", "entry-1")!.title).toBe("A winter menu");
  });

  it("supports the legacy publish plugin: insert, then items/publish", async () => {
    const cms = await startCms([
      { id: "News", fields: NEWS_FIELDS, plugins: [{ type: "PUBLISH" }] },
    ]);

    const result = written(
      await adapter(cms).write({
        target: target(),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-legacy-publish",
        expectedBaseRevision: null,
        action: "publish",
      }),
    );

    expect(result.live).toBe(true);
    expect(cms.stub.paths()).toContain("/wix-data/v2/items/publish");
    expect(cms.live("News", result.entryId)).toMatchObject({ title: "A winter menu", _published: true });
  });

  it("keeps a legacy publish-plugin draft unpublished", async () => {
    const cms = await startCms([
      { id: "News", fields: NEWS_FIELDS, plugins: [{ type: "PUBLISH" }] },
    ]);

    const result = written(
      await adapter(cms).write({
        target: target(),
        artifact: entry(TITLE_AND_SLUG),
        kind: "collection_entry",
        operationKey: "op-legacy-draft",
        expectedBaseRevision: null,
        action: "draft",
      }),
    );

    expect(result.live).toBe(false);
    expect(cms.stub.paths()).not.toContain("/wix-data/v2/items/publish");
  });

  it("uses a mapped visibility slot as the draft surface on a plain collection", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: [...NEWS_FIELDS, { key: "published", type: "BOOLEAN", required: true }],
      },
    ]);
    const destination = adapter(cms, { visibilitySlot: "published" });

    const draft = written(
      await destination.write({
        target: target({ visibilitySlot: "published" }),
        artifact: entry([...TITLE_AND_SLUG, { slot: "published", value: "true" }]),
        kind: "collection_entry",
        operationKey: "op-visibility-draft",
        expectedBaseRevision: null,
        action: "draft",
      }),
    );
    expect(draft.live).toBe(false);
    expect(cms.live("News", draft.entryId)).toMatchObject({ published: false });

    const published = written(
      await destination.write({
        target: target({ entryId: draft.entryId, baseRevision: draft.revision, visibilitySlot: "published" }),
        artifact: entry([...TITLE_AND_SLUG, { slot: "published", value: "true" }]),
        kind: "collection_entry",
        operationKey: "op-visibility-publish",
        expectedBaseRevision: draft.revision,
        action: "publish",
      }),
    );
    expect(published.live).toBe(true);
    expect(cms.live("News", draft.entryId)).toMatchObject({ published: true });
  });

  it("refuses a draft when the mapped visibility slot is not in the collection", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const result = await adapter(cms, { visibilitySlot: "published" }).write({
      target: target({ visibilitySlot: "published" }),
      artifact: entry(TITLE_AND_SLUG),
      kind: "collection_entry",
      operationKey: "op-bad-visibility",
      expectedBaseRevision: null,
      action: "draft",
    });

    expect(result).toMatchObject({ state: "unsupported", code: "destination_not_mapped" });
    expect(cms.writes()).toEqual([]);
  });
});

describe("field validation", () => {
  it("refuses an unknown slot and writes nothing", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    for (const slot of ["guessed", "_updatedDate"]) {
      const result = await adapter(cms).write({
        target: target(),
        artifact: entry([...TITLE_AND_SLUG, { slot, value: "x" }]),
        kind: "collection_entry",
        operationKey: `op-unknown-${slot}`,
        expectedBaseRevision: null,
        action: "publish",
      });
      expect(result).toMatchObject({ state: "unsupported", code: "destination_unknown_slot" });
    }
    expect(cms.writes()).toEqual([]);
  });

  it("refuses a read-only slot", async () => {
    const cms = await startCms([
      { id: "News", fields: [...NEWS_FIELDS, { key: "owner", type: "TEXT", readOnly: true }] },
    ]);
    const result = await adapter(cms).write({
      target: target(),
      artifact: entry([...TITLE_AND_SLUG, { slot: "owner", value: "someone" }]),
      kind: "collection_entry",
      operationKey: "op-readonly",
      expectedBaseRevision: null,
      action: "publish",
    });

    expect(result).toMatchObject({ state: "unsupported", code: "destination_readonly_slot" });
    expect(cms.writes()).toEqual([]);
  });

  it("coerces NUMBER, BOOLEAN and DATE from text, and refuses values that do not fit", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: [...NEWS_FIELDS, { key: "count", type: "NUMBER" }, { key: "flag", type: "BOOLEAN" }, { key: "date", type: "DATE" }],
      },
    ]);
    const destination = adapter(cms);

    const result = written(
      await destination.write({
        target: target(),
        artifact: entry([
          ...TITLE_AND_SLUG,
          { slot: "count", value: "12" },
          { slot: "flag", value: "true" },
          { slot: "date", value: "2026-12-09T00:00:00Z" },
        ]),
        kind: "collection_entry",
        operationKey: "op-coerce",
        expectedBaseRevision: null,
        action: "publish",
      }),
    );
    expect(cms.live("News", result.entryId)).toMatchObject({
      count: 12,
      flag: true,
      date: { $date: "2026-12-09T00:00:00.000Z" },
    });

    for (const field of [
      { slot: "count", value: "twelve" },
      { slot: "count", value: "" },
      { slot: "flag", value: "yes" },
      { slot: "date", value: "not a date" },
    ]) {
      const refused = await destination.write({
        target: target(),
        artifact: entry([...TITLE_AND_SLUG, field]),
        kind: "collection_entry",
        operationKey: `op-refuse-${field.slot}-${field.value}`,
        expectedBaseRevision: null,
        action: "publish",
      });
      expect(refused).toMatchObject({ state: "unsupported", code: "destination_field_type" });
    }
    // Only the one accepted write reached the CMS.
    expect(cms.stub.requests.filter((request) => request.method === "POST" && request.pathname === "/wix-data/v2/items")).toHaveLength(1);
  });

  it("refuses a required slot type at write time too, because delivery never calls resolve", async () => {
    const cms = await startCms([
      {
        id: "News",
        fields: [{ key: "title", type: "TEXT", required: true }, { key: "hero", type: "IMAGE", required: true }],
      },
    ]);
    const result = await adapter(cms).write({
      target: target(),
      artifact: entry([{ slot: "title", value: "A winter menu" }]),
      kind: "collection_entry",
      operationKey: "op-required-image",
      expectedBaseRevision: null,
      action: "publish",
    });

    expect(result.state).toBe("unsupported");
    if (result.state !== "unsupported") return;
    expect(result.code).toBe("destination_schema_unsupported");
    expect(result.detail).toContain("hero (IMAGE)");
    expect(cms.writes()).toEqual([]);
  });

  it("refuses a create that leaves a required slot empty, naming it", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const result = await adapter(cms).write({
      target: target(),
      artifact: entry([{ slot: "title", value: "A winter menu" }]),
      kind: "collection_entry",
      operationKey: "op-required-missing",
      expectedBaseRevision: null,
      action: "publish",
    });

    expect(result.state).toBe("unsupported");
    if (result.state !== "unsupported") return;
    expect(result.code).toBe("destination_required_slot_missing");
    expect(result.detail).toContain("slug");
    expect(cms.writes()).toEqual([]);
  });

  it("refuses a visibility slot that is not BOOLEAN", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const destination = adapter(cms, { visibilitySlot: "title" });
    const request = {
      target: target({ visibilitySlot: "title" }),
      artifact: entry(TITLE_AND_SLUG),
      kind: "collection_entry" as const,
      operationKey: "op-visibility-type",
      expectedBaseRevision: null,
      action: "draft" as const,
    };

    expect(await destination.resolve(request.target, "collection_entry")).toMatchObject({
      state: "schema_unsupported",
      code: "destination_schema_unsupported",
    });
    expect(await destination.write(request)).toMatchObject({
      state: "unsupported",
      code: "destination_schema_unsupported",
    });
    expect(cms.writes()).toEqual([]);
  });

  it("derives only title/body slots that the collection actually has", async () => {
    const cms = await startCms([
      { id: "NotNews", fields: [{ key: "content", type: "RICH_TEXT", required: true }] },
    ]);
    const destination = adapter(cms, { collectionId: "NotNews" });
    const result = await destination.write({
      target: target({ collection: "NotNews" }),
      artifact: entry([], { title: "A title", body: "A body" }),
      kind: "collection_entry",
      operationKey: "op-unmapped",
      expectedBaseRevision: null,
      action: "publish",
    });

    expect(result).toMatchObject({ state: "unsupported", code: "destination_slots_unmapped" });
    expect(cms.writes()).toEqual([]);
  });

  it("refuses a second language the collection has no slots for, instead of skipping it", async () => {
    const cms = await startCms([{ id: "News", fields: NEWS_FIELDS }]);
    const result = await adapter(cms).write({
      target: target(),
      artifact: entry([], { title: "A winter menu", body: "Soup is on the winter menu." }),
      kind: "collection_entry",
      operationKey: "op-locale-unmapped",
      expectedBaseRevision: null,
      action: "publish",
    });

    expect(result).toMatchObject({ state: "unsupported", code: "destination_locale_unmapped" });
    if (result.state !== "unsupported") return;
    expect(result.detail).toContain("es");
    expect(result.detail).toContain("title_es");
    expect(cms.writes()).toEqual([]);
    expect(cms.live("News", "item-1")).toBeUndefined();
  });

  it("writes the alternate language into the collection's own locale slots when it has them", async () => {
    const cms = await startCms([
      {
        id: "Bilingual",
        fields: [
          { key: "title", type: "TEXT" },
          { key: "body", type: "RICH_TEXT" },
          { key: "title_es", type: "TEXT" },
          { key: "body_es", type: "RICH_TEXT" },
        ],
      },
    ]);
    const destination = adapter(cms, { collectionId: "Bilingual" });
    const result = written(
      await destination.write({
        target: target({ collection: "Bilingual" }),
        artifact: entry([], { title: "A winter menu", body: "Soup is on the winter menu." }),
        kind: "collection_entry",
        operationKey: "op-locale-mapped",
        expectedBaseRevision: null,
        action: "publish",
      }),
    );

    expect(cms.live("Bilingual", result.entryId)).toMatchObject({
      title_es: "Un menú de invierno",
      body_es: "La sopa está en el menú de invierno.",
    });
  });
});

describe("tenancy and the registry", () => {
  it("resolves only a site reference this account owns", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedCustomer(sqlite, "tenant-b");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://a.invalid', 'ready', 'wix')")
      .run();
    seedBinding(sqlite, "tenant-a", "wix_site", "site-a");
    seedBinding(sqlite, "tenant-b", "wix_site", "site-b");

    const previousKey = process.env.SITE_TOKEN_KEY;
    const previousStoreKey = process.env.SITE_TOKEN_KEY_STORE;
    const fixtureKey = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    process.env.SITE_TOKEN_KEY = fixtureKey;
    process.env.SITE_TOKEN_KEY_STORE = fixtureKey;
    try {
      sqlite
        .prepare(
          `INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at)
           VALUES ('site-a', 'wix', 'headless-client', ?, 'project-a', 'active', '2026-12-01T00:00:00Z')`,
        )
        .run(await sealSecret(JSON.stringify({ clientId: "client-a", clientSecret: "fixture-secret" })));

      expect(await destinationAuthorised(database, "tenant-a", "site-a")).toBe(true);
      expect(await destinationAuthorised(database, "tenant-b", "site-a")).toBe(false);
      expect(await wixDestinationFor(database, "tenant-a", target({ reference: "site-a" }))).not.toBeNull();
      expect(await wixDestinationFor(database, "tenant-b", target({ reference: "site-a" }))).toBeNull();
    } finally {
      if (previousKey === undefined) delete process.env.SITE_TOKEN_KEY;
      else process.env.SITE_TOKEN_KEY = previousKey;
      if (previousStoreKey === undefined) delete process.env.SITE_TOKEN_KEY_STORE;
      else process.env.SITE_TOKEN_KEY_STORE = previousStoreKey;
    }
  });

  it("does not treat an EmDash site as a Wix destination", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://a.invalid', 'ready')")
      .run();
    seedBinding(sqlite, "tenant-a", "wix_site", "site-a");

    expect(await wixDestinationFor(database, "tenant-a", target({ reference: "site-a" }))).toBeNull();
  });
});
