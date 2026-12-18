import { afterEach, describe, expect, it } from "vitest";

import {
  approveContentJobArtifact,
  claimManualOccurrence,
  createContentJob,
  readContentJobRun,
  runContentJob,
  type ContentJobMessage,
  type ContentJobDeps,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { destinationAuthorised, type DestinationAdapter, type DestinationSchema } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { readOwnerContentContext } from "@/lib/content-job-context";
import { HttpEditorialClient } from "@/lib/editorial-client";
import { wixContentDestination } from "@/lib/wix-content-destination";
import { FakeProvider, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubRequest, type StubReply } from "./fixtures/http-stub";
import type { D1Database } from "@/lib/d1";

/**
 * A `collection_entry` job, end to end, with the real destination adapter and the real Editorial
 * client. The only doubles left are the local HTTP stub (which answers the recorded Wix Data and
 * Editorial shapes on 127.0.0.1) and the evidence provider, which is not what this slice tests.
 *
 * What is proven here is the shared path, with no tenant branch: the schema `resolve` read reaches
 * the brief as the collection's own slot names, the fields Editorial observed reach the
 * destination unchanged, and a field the document left out is refused by the adapter instead of
 * being invented.
 */

const COLLECTION = "Guides";

const GUIDE_FIELDS = [
  { key: "title", type: "TEXT", required: true },
  { key: "slug", type: "SLUG", required: true },
  { key: "summary", type: "TEXT" },
  { key: "_id", type: "TEXT", systemField: true },
  { key: "_updatedDate", type: "DATETIME", systemField: true },
];

const EXPECTED_SCHEMA: DestinationSchema = {
  schemaId: COLLECTION,
  schemaRevision: "2",
  slots: [
    { slot: "title", type: "TEXT", required: true, readOnly: false },
    { slot: "slug", type: "SLUG", required: true, readOnly: false },
    { slot: "summary", type: "TEXT", required: false, readOnly: false },
  ],
};

const other: Stub[] = [];
let clientSeq = 0;

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

function setup(): { database: D1Database } {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  return { database };
}

function message(run: ContentJobRun): ContentJobMessage {
  return {
    kind: "content-job",
    version: 1,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    leaseOwner: run.leaseOwner ?? "",
  };
}

async function drive(database: D1Database, runId: string, deps: ContentJobDeps) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, FIXED_NOW);
  for (let index = 0; index < 6 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, FIXED_NOW);
  }
  return result;
}

function artifactDocument(values: { slot: string; value: string }[]) {
  return {
    schemaVersion: "deliverable/1",
    kind: "collection_entry",
    locale: "en",
    title: values.find((field) => field.slot === "title")?.value ?? "",
    fields: values,
  };
}

/**
 * One local socket that answers both services: the Wix Data calls the destination makes, and the
 * Editorial generation calls the brief is posted to. Nothing leaves 127.0.0.1.
 */
async function startServices(options: { documentFields: { slot: string; value: string }[] }) {
  const items = new Map<string, Record<string, unknown>>();
  let created = 0;
  let tick = 0;
  const nextDate = () => ({ $date: new Date(Date.UTC(2026, 0, 1, 0, 0, ++tick)).toISOString() });

  const stub = await startStub((request: StubRequest): StubReply => {
    const { method, pathname } = request;

    if (method === "POST" && pathname === "/oauth2/token") {
      return { json: { access_token: "stub-token", expires_in: 14_400 } };
    }

    if (method === "GET" && pathname === `/wix-data/v2/collections/${COLLECTION}`) {
      return {
        json: {
          collection: {
            id: COLLECTION,
            revision: 2,
            displayName: COLLECTION,
            displayField: "title",
            fields: GUIDE_FIELDS.map((field) => ({
              displayName: field.key,
              readOnly: false,
              immutable: false,
              systemField: false,
              ...field,
            })),
            plugins: [],
          },
        },
      };
    }

    if (method === "POST" && pathname === "/wix-data/v2/items") {
      const body = request.body as { dataCollectionId?: string; dataItem?: { data?: Record<string, unknown> } };
      const id = `item-${(created += 1)}`;
      const data = { ...(body.dataItem?.data ?? {}), _updatedDate: nextDate() };
      items.set(id, data);
      return { status: 201, json: { dataItem: { id, dataCollectionId: body.dataCollectionId, data } } };
    }

    if (method === "GET" && pathname.startsWith("/wix-data/v2/items/")) {
      const id = decodeURIComponent(pathname.slice("/wix-data/v2/items/".length));
      const data = items.get(id);
      if (!data) return { status: 404, json: { details: { applicationError: { code: "ITEM_NOT_FOUND" } } } };
      return { json: { dataItem: { id, dataCollectionId: request.query.get("dataCollectionId") ?? "", data } } };
    }

    if (method === "POST" && pathname === "/v1/generations") {
      return {
        status: 202,
        json: {
          schemaVersion: "generation/1",
          requestId: "post_1",
          tenant: "fixture-site-editorial",
          state: "queued",
          outcome: null,
          artifactsAvailable: false,
          artifacts: [],
          evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
          evidenceSource: null,
          delivery: { state: "pending" },
          error: "",
          nextActions: ["wait", "cancel"],
        },
      };
    }

    if (method === "GET" && pathname === "/v1/generations/post_1") {
      return {
        status: 200,
        json: {
          schemaVersion: "generation/1",
          requestId: "post_1",
          tenant: "fixture-site-editorial",
          state: "ready",
          outcome: "completed",
          artifactsAvailable: true,
          artifacts: [
            {
              locale: "en",
              deliverable: "collection_entry",
              role: "original",
              parentRevision: "",
              hash: "sha256:artifact-en",
              status: "verified",
              revision: 1,
              document: artifactDocument(options.documentFields),
            },
          ],
          evidence: { status: "supported", supported: 3, unassessed: 0, unsupported: 0 },
          evidenceSource: null,
          delivery: { state: "not_requested" },
          error: "",
          nextActions: ["publish", "cancel"],
        },
      };
    }

    return { status: 500, json: { message: `unexpected ${method} ${pathname}` } };
  });
  other.push(stub);

  clientSeq += 1;
  const destination: DestinationAdapter = wixContentDestination({
    mapping: {
      siteId: "fixture-site",
      siteRef: "fixture-project",
      collectionId: COLLECTION,
      draftsCollectionId: null,
      visibilitySlot: null,
      domain: "https://fixture.invalid",
    },
    credential: { clientId: `fixture-client-${clientSeq}`, clientSecret: "fixture-secret", siteRef: "fixture-project" },
    baseUrl: stub.url,
  });
  return { stub, destination, items };
}

function depsForServices(
  database: D1Database,
  services: { stub: Stub; destination: DestinationAdapter },
  timeoutMs = 1000,
): ContentJobDeps {
  return {
    now: () => FIXED_NOW,
    // The one production rule the executor trusts: a reference the account does not hold is no
    // destination. The real Wix adapter is returned for the authorised one.
    destinationFor: async (customerId: string, target) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? services.destination : null,
    mappingFor: (customerId: string, destinationRef: string) => readContentJobMapping(database, customerId, destinationRef),
    provider: new FakeProvider(),
    editorial: new HttpEditorialClient({
      settings: async () => ({ baseUrl: services.stub.url, token: "editorial-token" }),
      ownerContext: (customerId) => readOwnerContentContext(database, customerId),
      timeoutMs,
    }),
  };
}

async function collectionJob(database: D1Database) {
  return createContentJob(
    database,
    {
      customerId: "tenant-a",
      contentKind: "collection_entry",
      instruction: "Add the winter menu as a guide entry",
      destinationRef: "fixture-site",
      target: { collection: COLLECTION },
      locales: ["en"],
      delivery: "publish",
      createdBy: "fixture-owner",
    },
    FIXED_NOW,
  );
}

function briefs(stub: Stub): Record<string, unknown>[] {
  return stub.requests
    .filter((request) => request.method === "POST" && request.pathname === "/v1/generations")
    .map((request) => request.body as Record<string, unknown>);
}

describe("delivering a collection entry", () => {
  it("names the destination's slots in the brief and writes the observed fields unchanged", async () => {
    const { database } = setup();
    const services = await startServices({
      documentFields: [
        { slot: "title", value: "The winter menu" },
        { slot: "slug", value: "winter-menu" },
        { slot: "summary", value: "Soup is on." },
      ],
    });
    const job = await collectionJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-collection", now: FIXED_NOW });
    const deps = depsForServices(database, services);
    const waiting = await drive(database, claimed!.run.id, deps);

    // The schema was read once and kept on the run, so the later brief names it.
    const resolved = (await readContentJobRun(database, claimed!.run.id))!;
    expect(JSON.parse(resolved.destinationSchemaJson!)).toEqual(EXPECTED_SCHEMA);

    const [brief] = briefs(services.stub);
    expect(brief).toBeDefined();
    const action = (brief!.requirements as { action: string }).action;
    expect(action).toContain("Add the winter menu as a guide entry");
    // The slot list is the brief's structured collection, not prose: one account of the contract.
    const collection = (brief!.destination as { collection: { id: string; revision: string; slots: { slot: string; type: string; required: boolean }[] } }).collection;
    expect(collection.id).toBe(EXPECTED_SCHEMA.schemaId);
    expect(collection.revision).toBe(EXPECTED_SCHEMA.schemaRevision);
    expect(collection.slots).toEqual([
      { slot: "title", type: "TEXT", required: true },
      { slot: "slug", type: "SLUG", required: true },
      { slot: "summary", type: "TEXT", required: false },
    ]);
    expect(JSON.stringify(collection)).not.toContain("_id");
    expect(JSON.stringify(collection)).not.toContain("_updatedDate");
    expect(brief!.deliverable).toBe("collection_entry");

    // Publish is the platform's own gate: the draft is assessed and waits for approval.
    expect(waiting.state).toBe("held");
    expect(waiting.run!.reasonCode).toBe("approval_required");
    expect(services.items.size).toBe(0);

    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, claimed!.run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const delivered = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(delivered.state).toBe("succeeded");

    // Exactly the fields Editorial observed reached the CMS, under its own names: no `body` was
    // invented from the flattened text and no slot was renamed.
    const stored = services.items.get("item-1")!;
    expect(stored.title).toBe("The winter menu");
    expect(stored.slug).toBe("winter-menu");
    expect(stored.summary).toBe("Soup is on.");
    expect(stored).not.toHaveProperty("body");
    expect(Object.keys(stored).filter((key) => !key.startsWith("_")).sort()).toEqual(["slug", "summary", "title"]);
    // A second run does not write a second entry.
    const duplicate = await runContentJob(database, message(delivered.run!), deps, FIXED_NOW);
    expect(duplicate.state).toBe("succeeded");
    expect(services.items.size).toBe(1);
  });

  it("lets the adapter refuse a document that leaves a required slot missing", async () => {
    const { database } = setup();
    const services = await startServices({
      documentFields: [
        { slot: "title", value: "The winter menu" },
        { slot: "summary", value: "Soup is on." },
      ],
    });
    const job = await collectionJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-missing", now: FIXED_NOW });
    const deps = depsForServices(database, services);
    await drive(database, claimed!.run.id, deps);
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, claimed!.run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_required_slot_missing");
    expect(result.run!.reasonDetail).toContain("slug");
    // The refusal is the destination's, and nothing was inserted.
    expect(services.items.size).toBe(0);
    expect(services.stub.requests.filter((request) => request.method === "POST" && request.pathname === "/wix-data/v2/items")).toHaveLength(0);
  });

  it("holds before any Editorial call when the collection schema cannot be read", async () => {
    const { database } = setup();
    const stub = await startStub((request) => {
      if (request.method === "POST" && request.pathname === "/oauth2/token") {
        return { json: { access_token: "stub-token", expires_in: 14_400 } };
      }
      if (request.pathname.startsWith("/wix-data/v2/collections/")) {
        return { status: 404, json: { message: "collection not found" } };
      }
      return { status: 500, json: { message: `unexpected ${request.pathname}` } };
    });
    other.push(stub);
    clientSeq += 1;
    const destination: DestinationAdapter = wixContentDestination({
      mapping: {
        siteId: "fixture-site",
        siteRef: "fixture-project",
        collectionId: COLLECTION,
        draftsCollectionId: null,
        visibilitySlot: null,
        domain: null,
      },
      credential: { clientId: `fixture-client-${clientSeq}`, clientSecret: "fixture-secret", siteRef: "fixture-project" },
      baseUrl: stub.url,
    });

    const job = await collectionJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-unreadable", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, depsForServices(database, { stub, destination }));

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_setup_required");
    expect(result.run!.stage).toBe("claimed");
    expect(briefs(stub)).toHaveLength(0);
  });
});
