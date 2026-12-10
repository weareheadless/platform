import { afterEach, describe, expect, it } from "vitest";

import { HttpEditorialClient, deriveAssessment, displayLocale, validationDetail, wireLocale } from "@/lib/editorial-client";
import type { ContentJobMapping } from "@/lib/content-job-mapping";
import type { OwnerContentContext, OwnerContextRead } from "@/lib/content-job-context";
import type { DestinationTarget, EvidenceManifest } from "@/lib/content-jobs";
import { startStub, type Stub } from "./fixtures/http-stub";

/**
 * The Editorial client against recorded service bodies.
 *
 * Every assertion is about the wire contract: the exact brief fields, the state mapping, the
 * assessment derivation, and the endpoints that are never named.
 */

const OWNER: OwnerContentContext = {
  revision: 3,
  name: "Fixture Bakery",
  market: "Bristol",
  audience: "People who live nearby",
  topics: ["bread", "seasonal produce"],
  services: ["baking"],
  language: "en",
  brief: "A small neighbourhood bakery.",
  facts: ["Open Tuesday to Sunday", "Everything is baked on the day"],
};

const MAPPING: ContentJobMapping = {
  tenantId: "cust_fixture",
  editorialTenant: "fixture-editorial",
  siteId: "crawl-site-1",
  projectId: "crawl-project-1",
  destinationSiteId: "wix-site-1",
  domain: "fixture.invalid",
};

const TARGET: DestinationTarget = { reference: "fixture-site", collection: null, entryId: null, baseRevision: null };

const MANIFEST: EvidenceManifest = {
  id: "m_7afbdf4a80e6a60f952a9014",
  hash: "sha256:2f83cc8d",
  itemCount: 2,
  gaps: [],
  expiresAt: null,
};

const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

async function stubFor(handler: Parameters<typeof startStub>[0]): Promise<Stub> {
  const stub = await startStub(handler);
  other.push(stub);
  return stub;
}

function clientFor(
  stub: Stub,
  options: { owner?: OwnerContextRead; timeoutMs?: number } = {},
): HttpEditorialClient {
  return new HttpEditorialClient({
    settings: async () => ({ baseUrl: stub.url, token: "test-token" }),
    ownerContext: async () => options.owner ?? { state: "ok", context: OWNER },
    timeoutMs: options.timeoutMs ?? 1000,
  });
}

function submitInput(overrides: Partial<Parameters<HttpEditorialClient["submit"]>[0]> = {}) {
  return {
    generationKey: "generation-key-1",
    contentKind: "article" as const,
    instruction: "Write about the winter menu",
    subject: "The winter menu",
    locales: ["en-US"],
    manifest: MANIFEST,
    target: TARGET,
    mapping: MAPPING,
    jobId: "job-1",
    runId: "run-1",
    customerId: "cust_fixture",
    ...overrides,
  };
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "generation/1",
    requestId: "post_8ccb201faba54e16",
    tenant: "fixture-editorial",
    state: "queued",
    outcome: null,
    artifactsAvailable: false,
    artifacts: [],
    evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
    evidenceSource: null,
    delivery: { state: "pending" },
    error: "",
    nextActions: ["wait", "cancel"],
    ...overrides,
  };
}

function artifact(overrides: Record<string, unknown> = {}) {
  return {
    locale: "en-us",
    deliverable: "article",
    role: "original",
    parentRevision: "",
    hash: "sha256:artifact-en",
    status: "verified",
    revision: 1,
    document: {},
    ...overrides,
  };
}

describe("locale mapping", () => {
  it("sends the tag lowercase and keeps its region, restoring the platform spelling on read", () => {
    expect(wireLocale("en-US")).toBe("en-us");
    // Editorial accepts the BCP 47 core, so a three-digit region is sendable as itself.
    expect(wireLocale("es-419")).toBe("es-419");
    expect(wireLocale("zh-Hant")).toBe("zh-hant");
    expect(displayLocale("en-us", ["en-US", "es-419"])).toBe("en-US");
    expect(displayLocale("es-419", ["en-US", "es-419"])).toBe("es-419");
    expect(displayLocale("fr", ["en-US"])).toBe("fr");
  });
});

describe("submit", () => {
  it("posts the decided brief and returns the queued post id", async () => {
    const stub = await stubFor((request) => {
      expect(request.method).toBe("POST");
      expect(request.pathname).toBe("/v1/generations");
      expect(request.headers.authorization).toBe("Bearer test-token");
      return { status: 202, json: envelope() };
    });

    const result = await clientFor(stub).submit(submitInput());
    expect(result).toMatchObject({ state: "running", postId: "post_8ccb201faba54e16" });

    const body = stub.requests[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      tenant: "fixture-editorial",
      mode: "brief",
      format: "article",
      deliverable: "article",
      locales: ["en-us"],
      idempotency_key: "generation-key-1",
      evidence: { manifest_hash: "sha256:2f83cc8d" },
      target: { mode: "new" },
      policy: { publish: false, approval: "none", on_unverified: "hold" },
      destination: { adapter: "filesystem", site_id: "wix-site-1", domain: "fixture.invalid" },
      metadata: {
        platform_job_id: "job-1",
        platform_run_id: "run-1",
        platform_customer_id: "cust_fixture",
      },
    });
    expect((body.topic as Record<string, unknown>).question).toBe("Write about the winter menu");
    expect((body.topic as Record<string, unknown>).angle).toBe("The winter menu");
    expect((body.topic as Record<string, unknown>).notes).toContain("Open Tuesday to Sunday");
    expect(body.business).toMatchObject({
      name: "Fixture Bakery",
      audience: "People who live nearby",
      topics: ["bread", "seasonal produce"],
      services: ["baking"],
      location: "Bristol",
      locale: "en",
      identity: "A small neighbourhood bakery.",
      voice_basis: "customer_context",
    });
    expect(body.requirements).toMatchObject({ action: "Write about the winter menu", why_now: "", must_link: [] });
  });

  it("takes requestId as the post id from a 200 idempotent replay", async () => {
    const stub = await stubFor(() => ({ status: 200, json: envelope({ requestId: "post_replayed" }) }));
    const result = await clientFor(stub).submit(submitInput());
    expect(result).toMatchObject({ state: "running", postId: "post_replayed" });
    expect(stub.requests).toHaveLength(1);
  });

  it("maps a 409 to generation_key_conflict and never mints a second key", async () => {
    const stub = await stubFor(() => ({
      status: 409,
      json: {
        error: "this idempotency key was used for a different payload; reusing it would return a result that does not answer this request",
      },
    }));
    const client = clientFor(stub);
    const result = await client.submit(submitInput());
    expect(result).toMatchObject({ state: "failed", postId: null, code: "generation_key_conflict" });
    const second = await client.submit(submitInput());
    expect(second).toMatchObject({ state: "failed", code: "generation_key_conflict" });
    expect(stub.requests).toHaveLength(2);
    expect(new Set(stub.requests.map((request) => (request.body as { idempotency_key?: string }).idempotency_key)).size).toBe(1);
  });

  it("maps a 422 to editorial_invalid_brief with owner-safe validation detail", async () => {
    const stub = await stubFor(() => ({
      status: 422,
      json: {
        detail: [
          {
            loc: ["body", "deliverable"],
            msg: "Input should be 'article', 'guide', 'translation' or 'site_copy'",
            type: "literal_error",
            input: "collection_entry",
            ctx: { expected: "a secret-ish internal enum" },
          },
        ],
      },
    }));
    const result = await clientFor(stub).submit(submitInput({ contentKind: "collection_entry" }));
    expect(result).toMatchObject({ state: "failed", postId: null, code: "editorial_invalid_brief" });
    if (result.state !== "failed") return;
    expect(result.detail).toContain("deliverable:");
    expect(result.detail).toContain("Input should be");
    expect(result.detail).not.toContain("collection_entry");
    expect(result.detail).not.toContain("secret-ish");
  });

  it("trims a 422 body to five field paths without echoing the request", () => {
    const detail = validationDetail({
      detail: Array.from({ length: 7 }, (_, index) => ({
        loc: ["body", `field${index}`],
        msg: "not allowed",
        input: "the whole brief",
      })),
    });
    expect(detail.split(";")).toHaveLength(5);
    expect(detail).not.toContain("the whole brief");
  });

  it("maps auth, missing, unavailable and failed responses to coded results", async () => {
    const cases: { status: number; body: unknown; code: string }[] = [
      { status: 401, body: { detail: "missing or unknown bearer token" }, code: "editorial_auth" },
      { status: 404, body: { error: "not found" }, code: "editorial_not_found" },
      { status: 503, body: { error: "AdapterUnavailable" }, code: "editorial_unavailable" },
      { status: 500, body: { error: "TypeError: boom" }, code: "editorial_failed" },
    ];
    for (const entry of cases) {
      const stub = await stubFor(() => ({ status: entry.status, json: entry.body }));
      const result = await clientFor(stub).submit(submitInput());
      expect(result).toMatchObject({ state: "failed", postId: null, code: entry.code });
    }
  });

  it("preserves a confirmed queue state on submit and observation", async () => {
    const stub = await stubFor(() => ({
      status: 200, json: envelope({ state: "queued", requestId: "post-queued" }),
    }));
    const client = clientFor(stub);
    expect(await client.submit(submitInput())).toMatchObject({
      state: "running", postId: "post-queued", code: "editorial_queued",
    });
    expect(await client.observe({ generationKey: "key-1", postId: "post-queued", locales: ["en"] }))
      .toMatchObject({ state: "running", postId: "post-queued", code: "editorial_queued" });
  });

  it("treats a publish-related 403 as our brief bug, not a retry", async () => {
    const stub = await stubFor(() => ({
      status: 403,
      json: { error: "creating a post that publishes needs the publish scope; create it with policy.publish=false and publish it explicitly" },
    }));
    const result = await clientFor(stub).submit(submitInput());
    expect(result).toMatchObject({ state: "failed", code: "editorial_invalid_brief" });
  });

  it("returns a bounded retry with a null post id on a timeout", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope(), delayMs: 300 }));
    const result = await clientFor(stub, { timeoutMs: 40 }).submit(submitInput());
    expect(result).toMatchObject({ state: "running", postId: null, code: "editorial_timeout" });
  });

  it("holds before any request when the owner record is not confirmed", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    const result = await clientFor(stub, {
      owner: { state: "hold", code: "owner_facts_unconfirmed", detail: "still a draft" },
    }).submit(submitInput());
    expect(result).toMatchObject({ state: "held", postId: null, code: "owner_facts_unconfirmed" });
    expect(stub.requests).toHaveLength(0);
  });

  it("holds before any request when the credential is not configured", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    const client = new HttpEditorialClient({
      settings: async () => null,
      ownerContext: async () => ({ state: "ok", context: OWNER }),
    });
    const result = await client.submit(submitInput());
    expect(result).toMatchObject({ state: "held", postId: null, code: "editorial_not_configured" });
    expect(stub.requests).toHaveLength(0);
  });

  it("maps content kinds to the service's format and deliverable vocabulary", async () => {
    const expected: Record<string, { format: string; deliverable: string }> = {
      article: { format: "article", deliverable: "article" },
      collection_entry: { format: "page_update", deliverable: "collection_entry" },
      newsletter: { format: "article", deliverable: "newsletter_edition" },
    };
    for (const [kind, shape] of Object.entries(expected)) {
      const stub = await stubFor(() => ({ status: 202, json: envelope() }));
      await clientFor(stub).submit(submitInput({ contentKind: kind as never }));
      const body = stub.requests[0]!.body as Record<string, unknown>;
      expect(body.format).toBe(shape.format);
      expect(body.deliverable).toBe(shape.deliverable);
    }
  });

  it("sends a social job as a brief, because the service drafts copy it was not given", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    const result = await clientFor(stub).submit(submitInput({ contentKind: "social" as never }));
    expect(result).toMatchObject({ state: "running", postId: "post_8ccb201faba54e16" });
    const body = stub.requests[0]!.body as Record<string, unknown>;
    expect(body.format).toBe("social");
    expect(body.deliverable).toBe("social_copy");
    // Copy the platform did not commission is not sent: the writer drafts it from the manifest.
    expect(body).not.toHaveProperty("social");
  });

  it("refuses the same locale asked for twice instead of generating it twice", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    const result = await clientFor(stub).submit(submitInput({ locales: ["ES-419", "es-419"] }));
    expect(result).toMatchObject({ state: "failed", postId: null, code: "locale_duplicated" });
    expect(stub.requests).toHaveLength(0);
  });

  it("sends an update target only when the job names an existing entry", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    await clientFor(stub).submit(
      submitInput({ target: { reference: "fixture-site", collection: "posts", entryId: "entry-7", baseRevision: "rev-2" } }),
    );
    const body = stub.requests[0]!.body as Record<string, { mode?: string; external_id?: string }>;
    expect(body.target).toEqual({ mode: "update", external_id: "entry-7" });
  });

  it("declares a collection entry's writable slots structurally, never a read-only one", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    await clientFor(stub).submit(
      submitInput({
        contentKind: "collection_entry" as never,
        target: { reference: "fixture-site", collection: "Guides", entryId: null, baseRevision: null },
        schema: {
          schemaId: "Guides",
          schemaRevision: "2",
          slots: [
            { slot: "title", type: "TEXT", required: true, readOnly: false },
            { slot: "slug", type: "SLUG", required: true, readOnly: false },
            { slot: "summary", type: "TEXT", required: false, readOnly: false },
            // A slot a text entry cannot fill, and one only the destination writes.
            { slot: "hero", type: "IMAGE", required: false, readOnly: false },
            { slot: "ownerId", type: "TEXT", required: false, readOnly: true },
          ],
        },
      }),
    );
    const body = stub.requests[0]!.body as Record<string, unknown>;
    expect(body.deliverable).toBe("collection_entry");
    expect(body.format).toBe("page_update");
    // The instruction stays the instruction; the slots are its own structure in the brief, so
    // Editorial states them once and closes the field list against the same declaration.
    const action = (body.requirements as { action: string }).action;
    expect(action).toBe("Write about the winter menu");
    const destination = body.destination as {
      collection: { id: string; revision: string; slots: { slot: string; type: string; required: boolean }[] };
    };
    expect(destination.collection.id).toBe("Guides");
    expect(destination.collection.revision).toBe("2");
    expect(destination.collection.slots).toEqual([
      { slot: "title", type: "TEXT", required: true },
      { slot: "slug", type: "SLUG", required: true },
      { slot: "summary", type: "TEXT", required: false },
    ]);
  });

  it("leaves the instruction alone and declares no collection when the destination reported no schema", async () => {
    const stub = await stubFor(() => ({ status: 202, json: envelope() }));
    await clientFor(stub).submit(submitInput({ contentKind: "collection_entry" as never, schema: null }));
    const body = stub.requests[0]!.body as { requirements: { action: string }; destination: Record<string, unknown> };
    expect(body.requirements.action).toBe("Write about the winter menu");
    expect(body.destination).not.toHaveProperty("collection");
  });
});

describe("observe", () => {
  it("keeps polling while Editorial is working", async () => {
    const stub = await stubFor(() => ({ status: 200, json: envelope({ state: "drafting", nextActions: ["wait", "cancel"] }) }));
    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_1" });
    expect(result).toMatchObject({ state: "running", postId: "post_1" });
  });

  it("maps ready to settled and fetches text when the typed document is empty", async () => {
    const stub = await stubFor((request) => {
      if (request.pathname === "/v1/generations/post_1") {
        return {
          status: 200,
          json: envelope({
            requestId: "post_1",
            state: "ready",
            outcome: "completed",
            artifactsAvailable: true,
            artifacts: [artifact()],
            evidence: { status: "supported", supported: 4, unassessed: 0, unsupported: 0 },
            nextActions: ["publish", "cancel"],
          }),
        };
      }
      expect(request.pathname).toBe("/v1/posts/post_1/artifact/en-us");
      return {
        status: 200,
        json: { locale: "en-us", title: "The winter menu", body_markdown: "Soup, and more soup.", content_hash: "sha256:artifact-en" },
      };
    });

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_1", locales: ["en-US", "es-419"] });
    expect(result).toMatchObject({
      state: "settled",
      postId: "post_1",
      artifactHash: "sha256:artifact-en",
      assessment: "verified",
      outputs: [{ locale: "en-US", title: "The winter menu", body: "Soup, and more soup.", hash: "sha256:artifact-en" }],
    });
    expect(stub.paths()).toEqual(["/v1/generations/post_1", "/v1/posts/post_1/artifact/en-us"]);
  });

  it("uses a populated typed document without a second read", async () => {
    const stub = await stubFor(() => ({
      status: 200,
      json: envelope({
        requestId: "post_2",
        state: "awaiting_approval",
        outcome: "completed",
        artifactsAvailable: true,
        artifacts: [
          artifact({
            locale: "en-us",
            document: { schemaVersion: "deliverable/1", kind: "article", locale: "en-us", title: "Typed title", body_markdown: "Typed body" },
          }),
        ],
        evidence: { status: "supported", supported: 3, unassessed: 0, unsupported: 0 },
      }),
    }));
    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_2", locales: ["en-US"] });
    expect(result).toMatchObject({
      state: "settled",
      assessment: "verified",
      outputs: [{ locale: "en-US", title: "Typed title", body: "Typed body", hash: "sha256:artifact-en" }],
    });
    expect(stub.paths()).toEqual(["/v1/generations/post_2"]);
  });

  it("reads artifacts keyed by locale, the shape the post document uses", async () => {
    // The same service sends a list on the generation envelope and an object on the post
    // document. A key is a locale here, so it cannot be dropped as an unreadable envelope.
    const stub = await stubFor(() => ({
      status: 200,
      json: envelope({
        requestId: "post_keyed",
        state: "ready",
        outcome: "completed",
        artifactsAvailable: true,
        artifacts: {
          "en-us": artifact({ locale: "en-us", hash: "sha256:keyed-en" }),
          "es-419": artifact({ locale: "es-419", hash: "sha256:keyed-es" }),
        },
        evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
      }),
    }));
    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_keyed", locales: ["en-US", "es-419"] });
    expect(result).toMatchObject({
      state: "settled",
      artifactHash: "sha256:keyed-en",
      outputs: [{ locale: "en-US", hash: "sha256:keyed-en" }, { locale: "es-419", hash: "sha256:keyed-es" }],
    });
  });

  it("keeps a collection entry's slot fields as structure, not only flattened body text", async () => {
    const stub = await stubFor(() => ({
      status: 200,
      json: envelope({
        requestId: "post_6",
        state: "ready",
        outcome: "completed",
        artifactsAvailable: true,
        artifacts: [
          artifact({
            locale: "en",
            deliverable: "collection_entry",
            document: {
              schemaVersion: "deliverable/1",
              kind: "collection_entry",
              locale: "en",
              fields: [
                { slot: "title", value: "The winter menu" },
                { slot: "slug", value: "winter-menu" },
                { slot: "summary", value: "Soup is on." },
              ],
            },
          }),
        ],
        evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
      }),
    }));

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_6", locales: ["en"] });
    if (result.state !== "settled") throw new Error(`expected settled, got ${result.state}`);
    expect(result.outputs[0]!.fields).toEqual([
      { slot: "title", value: "The winter menu" },
      { slot: "slug", value: "winter-menu" },
      { slot: "summary", value: "Soup is on." },
    ]);
    // A populated document is not re-read for text; the fields came from the envelope.
    expect(stub.paths()).toEqual(["/v1/generations/post_6"]);
  });

  it("keeps the fields from the per-locale artifact read when the typed document is empty", async () => {
    const stub = await stubFor((request) => {
      if (request.pathname === "/v1/generations/post_7") {
        return {
          status: 200,
          json: envelope({
            requestId: "post_7",
            state: "ready",
            outcome: "completed",
            artifactsAvailable: true,
            artifacts: [artifact({ locale: "en", deliverable: "collection_entry" })],
            evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
          }),
        };
      }
      expect(request.pathname).toBe("/v1/posts/post_7/artifact/en");
      return {
        status: 200,
        json: {
          locale: "en",
          content_hash: "sha256:artifact-en",
          fields: [
            { slot: "title", value: "The winter menu" },
            { slot: "slug", value: "winter-menu" },
          ],
        },
      };
    });

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_7", locales: ["en"] });
    if (result.state !== "settled") throw new Error(`expected settled, got ${result.state}`);
    expect(result.outputs[0]).toMatchObject({
      locale: "en",
      hash: "sha256:artifact-en",
      fields: [
        { slot: "title", value: "The winter menu" },
        { slot: "slug", value: "winter-menu" },
      ],
    });
  });

  it("yields no fields for a document that is not a field list", async () => {
    const stub = await stubFor(() => ({
      status: 200,
      json: envelope({
        requestId: "post_8",
        state: "ready",
        outcome: "completed",
        artifactsAvailable: true,
        artifacts: [
          artifact({ document: { schemaVersion: "deliverable/1", kind: "article", locale: "en-us", title: "Typed title", body_markdown: "Typed body" } }),
        ],
        evidence: { status: "supported", supported: 3, unassessed: 0, unsupported: 0 },
      }),
    }));

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_8", locales: ["en-US"] });
    if (result.state !== "settled") throw new Error(`expected settled, got ${result.state}`);
    expect(result.outputs[0]).not.toHaveProperty("fields");
  });

  it("returns held with the typed refusal's reason from the post read", async () => {
    const stub = await stubFor((request) => {
      if (request.pathname === "/v1/generations/post_3") {
        return { status: 200, json: envelope({ requestId: "post_3", state: "held", outcome: "held", error: "held by the editor" }) };
      }
      expect(request.pathname).toBe("/v1/posts/post_3");
      return {
        status: 200,
        json: {
          id: "post_3",
          state: "held",
          refusal: { decision: "refuse", reason: "no_thesis", rationale: "It summarises its sources.", stage: "commission/en" },
        },
      };
    });

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_3" });
    expect(result).toMatchObject({ state: "held", postId: "post_3", code: "editorial_held" });
    if (result.state !== "held") return;
    expect(result.detail).toContain("no_thesis");
    expect(result.detail).toContain("It summarises its sources.");
  });

  it("maps failed and cancelled to failed, keeping an evidence-provider code", async () => {
    for (const [state, error, code] of [
      ["failed", "evidence_timeout: the provider did not answer", "evidence_timeout"],
      ["cancelled", "", "editorial_failed"],
    ] as const) {
      const stub = await stubFor(() => ({ status: 200, json: envelope({ state, error }) }));
      const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_4" });
      expect(result).toMatchObject({ state: "failed", postId: "post_4", code });
    }
  });

  it("orders per-locale outputs by the request and keeps the full hash map", async () => {
    const stub = await stubFor((request) => {
      if (request.pathname.startsWith("/v1/generations/")) {
        return {
          status: 200,
          json: envelope({
            requestId: "post_5",
            state: "ready",
            outcome: "completed",
            artifactsAvailable: true,
            artifacts: [
              artifact({ locale: "es-419", hash: "sha256:artifact-es" }),
              artifact({ locale: "en-us", hash: "sha256:artifact-en" }),
            ],
            evidence: { status: "supported", supported: 5, unassessed: 0, unsupported: 0 },
          }),
        };
      }
      const locale = request.pathname.split("/").pop()!;
      return { status: 200, json: { locale, title: `Title ${locale}`, body_markdown: `Body ${locale}`, content_hash: `sha256:artifact-${locale}` } };
    });

    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_5", locales: ["en-US", "es-419"] });
    if (result.state !== "settled") throw new Error(`expected settled, got ${result.state}`);
    expect(result.outputs.map((output) => output.locale)).toEqual(["en-US", "es-419"]);
    expect(result.outputs.map((output) => output.hash)).toEqual(["sha256:artifact-en", "sha256:artifact-es"]);
    expect(result.artifactHash).toBe("sha256:artifact-en");
  });

  it("derives an unassessed assessment from evidence it could not prove", async () => {
    const evidence = { status: "partial", supported: 2, unassessed: 1, unsupported: 0 };
    expect(deriveAssessment(["verified"], evidence, "completed_with_gaps")).toBe("unassessed");
    expect(deriveAssessment(["incomplete"], evidence, "completed_with_gaps")).toBe("unassessed");
    expect(deriveAssessment(["verified"], { status: "partial", unassessed: 0 }, null)).toBe("verified");
    expect(deriveAssessment(["verified"], { status: "supported" }, null)).toBe("verified");
    expect(deriveAssessment(["held"], { status: "supported" }, null)).toBe("held");
    expect(deriveAssessment(["verified"], { status: "none" }, null)).toBe("unassessed");
  });

  it("never calls publish or approve, and never reads by generation key", async () => {
    const stub = await stubFor((request) => {
      if (request.pathname === "/v1/generations") return { status: 202, json: envelope() };
      if (request.pathname === "/v1/generations/post_1") return { status: 200, json: envelope({ requestId: "post_1", state: "ready", artifactsAvailable: true, artifacts: [artifact()], outcome: "completed", evidence: { status: "supported" } }) };
      return { status: 200, json: { locale: "en-us", title: "T", body_markdown: "B", content_hash: "sha256:artifact-en" } };
    });
    const client = clientFor(stub);
    await client.submit(submitInput());
    await client.observe({ generationKey: "generation-key-1", postId: "post_1" });
    for (const path of stub.paths()) {
      expect(path).not.toMatch(/publish|approve/);
      expect(path).not.toContain("generation-key-1");
    }
    expect((client as unknown as Record<string, unknown>).publish).toBeUndefined();
    expect((client as unknown as Record<string, unknown>).approve).toBeUndefined();
  });

  it("fails a missing post id honestly instead of inventing a read-by-key route", async () => {
    const stub = await stubFor(() => ({ status: 200, json: envelope() }));
    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: null });
    expect(result).toMatchObject({ state: "failed", code: "editorial_not_found" });
    expect(stub.requests).toHaveLength(0);
  });

  it("keeps a transient observe failure non-terminal so the post is not lost", async () => {
    const stub = await stubFor(() => ({ status: 503, json: { error: "AdapterUnavailable" } }));
    const result = await clientFor(stub).observe({ generationKey: "key-1", postId: "post_6" });
    expect(result).toMatchObject({ state: "running", postId: "post_6", code: "editorial_unavailable" });
  });
});
