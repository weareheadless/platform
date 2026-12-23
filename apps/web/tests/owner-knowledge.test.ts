import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  credential: vi.fn(),
  refs: vi.fn(),
  prepare: vi.fn(),
}));

vi.mock("@/lib/crawlseo", () => {
  class CrawlSeoRefusal extends Error {
    readonly status: number;
    readonly code: string | null;
    readonly currentRevision: number | null;
    constructor(status: number, path: string, detail: string, code: string | null, currentRevision: number | null) {
      super(`CrawlSEO ${path} returned ${status}${detail ? `: ${detail}` : ""}`);
      this.name = "CrawlSeoRefusal";
      this.status = status;
      this.code = code;
      this.currentRevision = currentRevision;
    }
  }
  return { crawlseoServicePost: mocks.post, CrawlSeoRefusal };
});
vi.mock("@/lib/project-credentials", () => ({ readCustomerCredential: mocks.credential }));
vi.mock("@/lib/crawlseo-refs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crawlseo-refs")>()),
  readCrawlseoRefs: mocks.refs,
}));

import { CrawlSeoRefusal } from "@/lib/crawlseo";
import { crawlseoRefsFrom } from "@/lib/crawlseo-refs";
import { canonicalKnowledgeDocumentId, publishOwnerKnowledge } from "@/lib/owner-knowledge";
import type { Brandscript, BusinessProfile } from "@/lib/profile";

const profile: BusinessProfile = {
  id: "profile-1",
  customer_id: "customer-1",
  site_id: "site-1",
  status: "ready",
  name: "Fern & Fig",
  language: "en",
  audience: "People in Ghent who live in flats",
  market: "Ghent",
  brand_voice: "Warm and plain",
  services: ["houseplants", "repotting"],
  topics: ["plant care"],
  goals: ["be found for plant shop Ghent"],
  competitors: ["a chain garden centre"],
  facts: ["Open Tuesday to Saturday"],
  brandscript: null,
  brief: "A plant shop in Ghent.",
  photos: [],
  sync_state: null,
  sync_detail: null,
  synced_at: null,
  revision: 1,
  published_json: null,
  knowledge_document_id: null,
  knowledge_revision: null,
  knowledge_state: null,
  knowledge_detail: null,
  knowledge_published_at: null,
  created_at: "2026-01-01",
  updated_at: "2026-12-01T10:00:00Z",
};

/** Captures the UPDATE the publisher records, and nothing else. */
function database() {
  const bound: unknown[][] = [];
  const run = vi.fn().mockResolvedValue({});
  const bind = vi.fn((...args: unknown[]) => {
    bound.push(args);
    return { run };
  });
  mocks.prepare.mockReturnValue({ bind });
  return { database: { prepare: mocks.prepare } as unknown as Parameters<typeof publishOwnerKnowledge>[0], bound };
}

const credential = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  token: "cseo_token",
  scopes: ["document:read", "document:write"],
  issuedAt: "2026-12-01",
};

const PROJECT = "project-1";
const DOCUMENT_ID = canonicalKnowledgeDocumentId(PROJECT);
const document = {
  workspaceId: "workspace-1",
  projectId: PROJECT,
  documentId: DOCUMENT_ID,
  revision: 4,
  acceptedRevision: 3,
  state: "working",
};

describe("publishing the owner's declarations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The account's CrawlSEO record: the project step is done, no site registered by id, so the
    // profile's site is reached at project level.
    mocks.refs.mockImplementation(async (_db: unknown, customerId: string) =>
      crawlseoRefsFrom(customerId, [{ step: "crawlseo_project", state: "done" }]),
    );
    mocks.credential.mockResolvedValue(credential);
    mocks.post.mockResolvedValue(document);
  });

  it("writes a revision with a precondition, provenance and a stable key", async () => {
    const { database: db } = database();
    const outcome = await publishOwnerKnowledge(db, profile);

    expect(outcome).toMatchObject({ state: "published", revision: 1, documentRevision: 4 });
    const [path, body, token, timeoutMs] = mocks.post.mock.calls[0] as [string, Record<string, unknown>, string, number];
    expect(path).toBe("/api/projects/knowledge");
    expect(token).toBe("cseo_token");
    expect(timeoutMs).toBe(25_000);
    expect(body).toMatchObject({
      schemaVersion: "business-knowledge/1",
      kind: "document_write",
      workspaceId: "workspace-1",
      projectId: "project-1",
      documentId: DOCUMENT_ID,
      expectedRevision: 0,
    });
    expect(body.documentId).toBe("business-project-1");
    expect(String(body.idempotencyKey)).toMatch(/^weareheadless:profile-1:1:[0-9a-f]{8}$/);
    const changes = body.changes as Record<string, { value: unknown; provenance: Record<string, unknown>; publicationUse: string }>;
    expect(Object.keys(changes).sort()).toEqual([
      "audienceLanguages",
      "businessName",
      "conversionGoals",
      "market",
      "ownerStatements",
      "services",
      "voice",
    ]);
    expect(changes.businessName?.value).toBe("Fern & Fig");
    expect(changes.audienceLanguages?.value).toEqual(["en"]);
    expect(changes.businessName?.provenance).toMatchObject({
      kind: "owner_input",
      sourceId: "profile-1",
      originSystem: "weareheadless",
      originRecordId: "profile-1",
      originRevision: 1,
      actor: { type: "owner", id: "customer-1" },
      status: "owner_confirmed",
      evidenceUri: null,
    });
    expect(changes.businessName?.publicationUse).toBe("approved");
    expect(changes.ownerStatements?.value).toEqual(["Open Tuesday to Saturday"]);
  });

  it("publishes the accepted brandscript and the owner's statements with owner provenance", async () => {
    const brandscript: Brandscript = {
      oneLiner: "Houseplants that thrive in a Ghent flat, chosen for your light.",
      segments: [
        {
          key: "flat-renter",
          name: "Flat renters",
          desire: "Plants that survive a dark flat",
          problem: {
            external: "Rooms with little daylight",
            internal: "They feel like plants always die on them",
            philosophical: "A rented flat still deserves to feel alive",
          },
          villain: "Low light",
          empathy: "We understand how discouraging a wilted plant is.",
          proof: ["Open Tuesday to Saturday"],
          plan: ["Send a photo of your room", "We pick three plants that fit", "Repotting and care advice at the shop"],
          directCta: "Book a plant check",
          transitionalCta: "Read our low-light guide",
          stakes: "Another plant quietly dying on the windowsill",
          success: "A flat full of plants that keep growing",
          searchStages: ["low light houseplants", "hard to kill indoor plants"],
        },
      ],
    };
    const withBrandscript: BusinessProfile = { ...profile, brandscript };
    const { database: db } = database();
    const outcome = await publishOwnerKnowledge(db, withBrandscript);
    expect(outcome).toMatchObject({ state: "published", revision: 1 });
    const body = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    const changes = body.changes as Record<string, { value: unknown; provenance: Record<string, unknown>; publicationUse: string }>;
    expect(changes.brandscript?.value).toEqual(brandscript);
    expect(changes.brandscript?.provenance).toMatchObject({
      kind: "owner_input",
      originSystem: "weareheadless",
      originRecordId: "profile-1",
      status: "owner_confirmed",
    });
    expect(changes.brandscript?.publicationUse).toBe("approved");
    expect(changes.ownerStatements?.provenance).toMatchObject({
      kind: "owner_input",
      status: "owner_confirmed",
    });
    // The request hash is stable across key order inside the brandscript.
    const reordered: BusinessProfile = {
      ...withBrandscript,
      brandscript: {
        segments: brandscript.segments,
        oneLiner: brandscript.oneLiner,
      },
    };
    const { declarationValues } = await import("@/lib/owner-knowledge");
    expect(declarationValues(reordered)).toEqual(declarationValues(withBrandscript));
  });

  it("opens a new revision when only the brandscript changed", async () => {
    const brandscript: Brandscript = {
      oneLiner: "Plants for Ghent flats.",
      segments: [
        {
          key: "flat-renter",
          name: "Flat renters",
          desire: "Plants that survive",
          problem: { external: "Low light", internal: "Worry", philosophical: "A home should feel alive" },
          empathy: "We understand.",
          proof: [],
          plan: ["One", "Two", "Three"],
          directCta: "Book a plant check",
          stakes: "A dead plant",
          success: "A thriving flat",
        },
      ],
    };
    const changed: BusinessProfile = {
      ...profile,
      revision: 2,
      brandscript,
      published_json: JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants", "repotting"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
        },
        withdrawn: [],
      }),
    };
    const outcome = await publishOwnerKnowledge(database().database, changed);
    expect(outcome).toMatchObject({ state: "published", revision: 2 });
    const body = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(body.changes as Record<string, unknown>)).toEqual(["brandscript"]);
    expect(body.idempotencyKey).toMatch(/:profile-1:2:[0-9a-f]{8}$/);
  });

  it("withdraws the brandscript when the owner clears it", async () => {
    const cleared: BusinessProfile = {
      ...profile,
      revision: 2,
      brandscript: null,
      published_json: JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants", "repotting"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
          brandscript: {
            oneLiner: "Plants for Ghent flats.",
            segments: [
              {
                key: "flat-renter",
                name: "Flat renters",
                desire: "Plants that survive",
                problem: { external: "Low light", internal: "Worry", philosophical: "A home should feel alive" },
                empathy: "We understand.",
                proof: [],
                plan: ["One", "Two", "Three"],
                directCta: "Book a plant check",
                stakes: "A dead plant",
                success: "A thriving flat",
              },
            ],
          },
        },
        withdrawn: [],
      }),
    };
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, cleared);
    expect(outcome).toMatchObject({ state: "published", revision: 2 });
    expect(mocks.post).not.toHaveBeenCalled();
    const recorded = JSON.parse(String(bound.at(-1)?.[2] ?? "null")) as { withdrawn: string[] } | null;
    expect(recorded?.withdrawn).toEqual(["brandscript"]);
  });

  it("sends nothing when the words did not change and keeps the recorded document history", async () => {
    const published: BusinessProfile = {
      ...profile,
      revision: 1,
      knowledge_document_id: DOCUMENT_ID,
      knowledge_revision: 7,
      published_json: JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["repotting", "houseplants"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
        },
        withdrawn: [],
      }),
    };
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, published);
    expect(outcome.state).toBe("unchanged");
    expect(mocks.post).not.toHaveBeenCalled();
    const recorded = bound.at(-1) ?? [];
    expect(recorded[3]).toBe(DOCUMENT_ID);
    expect(recorded[4]).toBe(7);
  });

  it("names the fields the owner cleared as withdrawn", async () => {
    const cleared: BusinessProfile = {
      ...profile,
      revision: 2,
      published_json: JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
        },
        withdrawn: [],
      }),
      market: "",
    };
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, cleared);
    expect(outcome).toMatchObject({ state: "published", revision: 2 });
    const body = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    const changes = body.changes as Record<string, unknown>;
    expect(changes.market).toBeUndefined();
    // Only the field that changed in this revision is submitted; the rest stays as CrawlSEO has it.
    expect(Object.keys(changes)).toEqual(["services"]);
    // The withdrawn list is the platform's record: the merge write cannot express a removal.
    const recorded = JSON.parse(String(bound.at(-1)?.[2] ?? "null")) as { withdrawn: string[] } | null;
    expect(recorded?.withdrawn).toEqual(["market"]);
  });

  it("uses a recorded document id without migrating the existing document", async () => {
    const legacy: BusinessProfile = { ...profile, knowledge_document_id: "owner-context", knowledge_revision: 4 };
    mocks.post.mockResolvedValue({ ...document, documentId: "owner-context" });
    const outcome = await publishOwnerKnowledge(database().database, legacy);
    expect(outcome).toMatchObject({ state: "published", documentRevision: 4 });
    const body = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body.documentId).toBe("owner-context");
    expect(body.expectedRevision).toBe(4);
  });

  it("rebases the first publish onto the live project's canonical document", async () => {
    mocks.post
      .mockRejectedValueOnce(
        new CrawlSeoRefusal(409, "/api/projects/knowledge", "Document revision changed", "REVISION_CONFLICT", 5),
      )
      .mockResolvedValueOnce({ ...document, revision: 6 });
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, profile);
    expect(outcome).toMatchObject({ state: "published", revision: 1, documentRevision: 6 });
    expect(mocks.post).toHaveBeenCalledTimes(2);
    const first = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    const retried = mocks.post.mock.calls[1]?.[1] as Record<string, unknown>;
    expect(first.documentId).toBe("business-project-1");
    expect(first.expectedRevision).toBe(0);
    expect(retried.documentId).toBe("business-project-1");
    expect(retried.expectedRevision).toBe(5);
    expect(retried.idempotencyKey).toBe(first.idempotencyKey);
    const recorded = bound.at(-1) ?? [];
    expect(recorded[3]).toBe("business-project-1");
  });

  it("keeps an earlier withdrawal until the field is declared again", async () => {
    const changed: BusinessProfile = {
      ...profile,
      revision: 3,
      market: "",
      brand_voice: "Plain and warm",
      published_json: JSON.stringify({
        revision: 2,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants", "repotting"],
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
        },
        withdrawn: ["market"],
      }),
    };
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, changed);
    expect(outcome).toMatchObject({ state: "published", revision: 3 });
    const body = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(body.changes as Record<string, unknown>)).toEqual(["voice"]);
    const recorded = JSON.parse(String(bound.at(-1)?.[2] ?? "null")) as { withdrawn: string[] } | null;
    expect(recorded?.withdrawn).toEqual(["market"]);
  });

  it("does not overwrite facts when only a field was withdrawn", async () => {
    const withdrawnOnly: BusinessProfile = {
      ...profile,
      revision: 2,
      market: "",
      services: ["houseplants", "repotting"],
      published_json: JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants", "repotting"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
          ownerStatements: ["Open Tuesday to Saturday"],
        },
        withdrawn: [],
      }),
      knowledge_document_id: DOCUMENT_ID,
      knowledge_revision: 4,
    };
    const { database: db, bound } = database();
    const outcome = await publishOwnerKnowledge(db, withdrawnOnly);
    expect(outcome).toMatchObject({ state: "published", revision: 2 });
    expect(mocks.post).not.toHaveBeenCalled();
    const recorded = bound.at(-1) ?? [];
    expect(recorded[4]).toBe(4);
    expect(JSON.parse(String(recorded[2])).withdrawn).toEqual(["market"]);
  });

  it("fails before writing when the recorded document belongs to another project", async () => {
    const outcome = await publishOwnerKnowledge(database().database, {
      ...profile,
      knowledge_document_id: "business-project-2",
    });
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("different project");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("refuses a write response for another project", async () => {
    mocks.post.mockResolvedValue({ ...document, projectId: "project-2" });
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("different project");
    expect(outcome.documentRevision).toBeUndefined();
  });

  it("does not retry an idempotency conflict", async () => {
    mocks.post.mockRejectedValue(
      new CrawlSeoRefusal(409, "/api/projects/knowledge", "Idempotency key was reused with different content", "IDEMPOTENCY_CONFLICT", null),
    );
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("reused with different content");
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("does not pick a site when the account has several and none is the profile's", async () => {
    mocks.refs.mockImplementation(async (_db: unknown, customerId: string) =>
      crawlseoRefsFrom(customerId, [
        { step: "crawlseo_project", state: "done" },
        { step: "crawlseo_site:site-a", state: "done" },
        { step: "crawlseo_site:site-b", state: "done" },
      ]),
    );
    const outcome = await publishOwnerKnowledge(database().database, { ...profile, site_id: "site-c" });
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("exactly one is required");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says a tenant is not connected rather than failing", async () => {
    mocks.refs.mockImplementation(async (_db: unknown, customerId: string) => crawlseoRefsFrom(customerId, []));
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome).toMatchObject({ state: "not-connected" });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("refuses to write with a credential that cannot write", async () => {
    mocks.credential.mockResolvedValue({ ...credential, scopes: ["document:read"] });
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("not-credentialed");
    expect(outcome.detail).toContain("document:write");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("reports a tenant whose credential was never issued", async () => {
    mocks.credential.mockResolvedValue(null);
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("not-credentialed");
  });

  it("rebases once onto the revision a 409 reported", async () => {
    mocks.post
      .mockRejectedValueOnce(new CrawlSeoRefusal(409, "/api/projects/knowledge", "Document revision changed", "REVISION_CONFLICT", 9))
      .mockResolvedValueOnce(document);
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("published");
    expect(mocks.post).toHaveBeenCalledTimes(2);
    const retried = mocks.post.mock.calls[1]?.[1] as Record<string, unknown>;
    expect(retried.expectedRevision).toBe(9);
    // Same words, same key: a rebase is the same declaration, not a second one.
    expect(retried.idempotencyKey).toBe((mocks.post.mock.calls[0]?.[1] as Record<string, unknown>).idempotencyKey);
  });

  it("stops after one rebase and says what happened", async () => {
    mocks.post.mockRejectedValue(
      new CrawlSeoRefusal(409, "/api/projects/knowledge", "Document revision changed", "REVISION_CONFLICT", 9),
    );
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("409");
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it("fails a timed-out knowledge write without retrying it", async () => {
    mocks.post.mockRejectedValue(new Error("The operation was aborted due to timeout"));
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome).toMatchObject({ state: "failed", detail: "The operation was aborted due to timeout" });
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("never throws, so a failed publication cannot stop the owner's save", async () => {
    mocks.post.mockRejectedValue(new Error("CrawlSEO /api/projects/knowledge returned 500"));
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome).toMatchObject({ state: "failed" });
  });

  it("records the document revision that landed, not the one it asked for", async () => {
    const { database: db, bound } = database();
    mocks.post.mockResolvedValue({ ...document, revision: 7 });
    const outcome = await publishOwnerKnowledge(db, profile);
    expect(outcome).toMatchObject({ revision: 1, documentRevision: 7 });
    const recorded = bound.at(-1) ?? [];
    expect(recorded[4]).toBe(7);
    expect(recorded[2]).toContain(String(JSON.stringify(DOCUMENT_ID)));
  });
});
