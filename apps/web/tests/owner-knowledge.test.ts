import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  credential: vi.fn(),
  bindings: vi.fn(),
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
vi.mock("@/lib/project-credentials", () => ({ readProjectCredential: mocks.credential }));
vi.mock("@/lib/views", () => ({ readBindings: mocks.bindings }));

import { CrawlSeoRefusal } from "@/lib/crawlseo";
import { OWNER_CONTEXT_DOCUMENT, publishOwnerKnowledge } from "@/lib/owner-knowledge";
import type { BusinessProfile } from "@/lib/profile";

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

const document = { documentId: OWNER_CONTEXT_DOCUMENT, revision: 4, acceptedRevision: 3, state: "working" };

describe("publishing the owner's declarations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bindings.mockResolvedValue([
      { system: "crawlseo_project", value: "project-1", note: null },
      { system: "crawlseo_site", value: "site-1", note: null },
    ]);
    mocks.credential.mockResolvedValue(credential);
    mocks.post.mockResolvedValue(document);
  });

  it("writes a revision with a precondition, provenance and a stable key", async () => {
    const { database: db } = database();
    const outcome = await publishOwnerKnowledge(db, profile);

    expect(outcome).toMatchObject({ state: "published", revision: 1, documentRevision: 4 });
    const [path, body, token] = mocks.post.mock.calls[0] as [string, Record<string, unknown>, string];
    expect(path).toBe("/api/projects/knowledge");
    expect(token).toBe("cseo_token");
    expect(body).toMatchObject({
      schemaVersion: "business-knowledge/1",
      kind: "document_write",
      workspaceId: "workspace-1",
      projectId: "project-1",
      documentId: OWNER_CONTEXT_DOCUMENT,
      expectedRevision: 0,
    });
    expect(String(body.idempotencyKey)).toMatch(/^weareheadless:profile-1:1:[0-9a-f]{8}$/);
    const changes = body.changes as Record<string, { value: unknown; provenance: Record<string, unknown>; publicationUse: string }>;
    expect(Object.keys(changes).sort()).toEqual([
      "audienceLanguages",
      "businessName",
      "conversionGoals",
      "market",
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
  });

  it("sends nothing when the words did not change", async () => {
    const published: BusinessProfile = {
      ...profile,
      revision: 1,
      published_json: JSON.stringify({
        revision: 1,
        documentId: OWNER_CONTEXT_DOCUMENT,
        values: {
          businessName: "Fern & Fig",
          services: ["repotting", "houseplants"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["be found for plant shop Ghent"],
          audienceLanguages: ["en"],
        },
        withdrawn: [],
      }),
    };
    const outcome = await publishOwnerKnowledge(database().database, published);
    expect(outcome.state).toBe("unchanged");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("names the fields the owner cleared as withdrawn", async () => {
    const cleared: BusinessProfile = {
      ...profile,
      revision: 2,
      published_json: JSON.stringify({
        revision: 1,
        documentId: OWNER_CONTEXT_DOCUMENT,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: [],
          audienceLanguages: ["en"],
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
    // The withdrawn list is the platform's record: the merge write cannot express a removal.
    const recorded = JSON.parse(String(bound.at(-1)?.[2] ?? "null")) as { withdrawn: string[] } | null;
    expect(recorded?.withdrawn).toEqual(["market"]);
  });

  it("does not pick a binding when an account has more than one", async () => {
    mocks.bindings.mockResolvedValue([
      { system: "crawlseo_project", value: "project-1", note: null },
      { system: "crawlseo_project", value: "project-2", note: null },
      { system: "crawlseo_site", value: "site-1", note: null },
    ]);
    const outcome = await publishOwnerKnowledge(database().database, profile);
    expect(outcome.state).toBe("failed");
    expect(outcome.detail).toContain("exactly one of each");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says a tenant is not connected rather than failing", async () => {
    mocks.bindings.mockResolvedValue([]);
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
    expect(recorded[2]).toContain(String(JSON.stringify(OWNER_CONTEXT_DOCUMENT)));
  });
});
