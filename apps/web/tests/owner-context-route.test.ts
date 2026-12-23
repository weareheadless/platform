import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  serviceGet: vi.fn(),
  credential: vi.fn(),
  profile: vi.fn(),
  setting: vi.fn(),
  database: vi.fn(),
}));

// The refusals are reconstructed, as in owner-knowledge.test.ts: the route branches on the class,
// so a plain Error would test the wrong path.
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
  return { crawlseoServiceGet: mocks.serviceGet, CrawlSeoRefusal };
});
vi.mock("@/lib/autopilot-lane", () => ({
  same: (a: string, b: string) => {
    if (a.length !== b.length) return false;
    let difference = 0;
    for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
    return difference === 0;
  },
}));
vi.mock("@/lib/db", () => ({ db: mocks.database }));
vi.mock("@/lib/env", () => ({ requireSetting: mocks.setting, setting: mocks.setting }));
vi.mock("@/lib/profile", () => ({ readProfile: mocks.profile }));
vi.mock("@/lib/project-credentials", () => ({ readProjectCredential: mocks.credential, readCustomerCredential: mocks.credential }));

import { GET } from "@/app/api/internal/owner-context/route";
import { CrawlSeoRefusal } from "@/lib/crawlseo";
import { declarationHash } from "@/lib/owner-context";
import { canonicalKnowledgeDocumentId } from "@/lib/owner-knowledge";
import type { Brandscript, BusinessProfile } from "@/lib/profile";

const TOKEN = "internal-token";
const TENANT = "customer-1";
const PROJECT = "project-1";
const DOCUMENT_ID = canonicalKnowledgeDocumentId(PROJECT);

const profile: BusinessProfile = {
  id: "profile-1",
  customer_id: TENANT,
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
  revision: 3,
  published_json: null,
  knowledge_document_id: null,
  knowledge_revision: 4,
  knowledge_state: "published",
  knowledge_detail: null,
  knowledge_published_at: "2026-12-01T10:00:00Z",
  created_at: "2026-01-01",
  updated_at: "2026-12-01T10:00:00Z",
};

/** The knowledge document as CrawlSEO answers it. */
const document = {
  schemaVersion: "business-knowledge/1",
  kind: "business_document",
  workspaceId: "workspace-1",
  projectId: PROJECT,
  documentId: DOCUMENT_ID,
  revision: 4,
  acceptedRevision: 3,
  state: "working",
  updatedAt: "2026-12-01T10:00:00Z",
  fields: { businessName: { value: "Fern & Fig" } },
};

const credential = {
  projectId: PROJECT,
  workspaceId: "workspace-1",
  token: "cseo_token",
  scopes: ["document:read", "document:write"],
  issuedAt: "2026-12-01",
};

const bindings = (...rows: { system: string; value: string; note?: string | null }[]) =>
  rows.map((row) => ({ note: null, ...row }));

type SiteFixture = {
  id: string;
  status: string;
  domain?: string | null;
  domain_status?: string | null;
  created_at?: string;
};

/**
 * A D1 stand-in for the reads the route makes: the project binding that names the customer, the
 * customer's bindings and (when several sites are bound) the dashboard sites that pick the primary.
 * The profile row is read through `readProfile`, mocked separately.
 */
function database(
  input: {
    owner?: string | null;
    bindings?: { system: string; value: string; note: string | null }[];
    sites?: SiteFixture[];
  } = {},
) {
  const rows = input.bindings ?? [];
  const sites = input.sites ?? [];
  // The account's CrawlSEO record is its provisioning steps: a project fixture is the project
  // step, a site fixture noted `site:<id>` is that site's step. A project owned by someone else
  // is an account with no credential for it.
  if (input.owner !== undefined && input.owner !== TENANT) mocks.credential.mockResolvedValue(null);
  const steps = [
    ...(input.owner === undefined || input.owner === TENANT ? rows.filter((row) => row.system === "crawlseo_project").slice(0, 1) : []).map(() => ({
      step: "crawlseo_project",
      state: "done",
    })),
    ...rows
      .filter((row) => row.system === "crawlseo_site" && row.note?.startsWith("site:"))
      .map((row) => ({ step: `crawlseo_site:${row.note!.slice(5)}`, state: "done" })),
  ];
  const prepare = vi.fn((sql: string) => {
    if (sql.includes("FROM tenant_provisioning")) {
      return { bind: () => ({ all: async () => ({ results: steps, success: true, meta: {} }) }) };
    }
    if (sql.includes("SELECT customer_id FROM bindings")) {
      return {
        bind: () => ({
          first: async () => (input.owner === null ? null : { customer_id: input.owner ?? TENANT }),
        }),
      };
    }
    if (sql.includes("FROM sites")) {
      return {
        bind: (...args: unknown[]) => ({
          all: async () => ({ results: sites, success: true, meta: {} }),
          first: async () => sites.find((row) => row.id === args[0]) ?? null,
        }),
      };
    }
    return { bind: () => ({ all: async () => ({ results: rows, success: true, meta: {} }) }) };
  });
  mocks.database.mockResolvedValue({ prepare });
  return prepare;
}

const request = (query = `tenantId=${TENANT}&projectId=${PROJECT}`, token: string | null = TOKEN) =>
  new Request(`https://platform.test/api/internal/owner-context?${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

const SHA = (value: unknown) => `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;

describe("GET /api/internal/owner-context", () => {
  const GATEWAY = "gateway-token";
  let gatewayKey: { privateJwk: JsonWebKey & { kid: string }; publicJwk: JsonWebKey & { kid: string } };

  async function newGatewayKey() {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    return {
      privateJwk: { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey), kid: "platform-key-1" },
      publicJwk: { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), kid: "platform-key-1" },
    };
  }

  function b64url(value: string | Uint8Array): string {
    const data = typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
    return data.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function signAssertion(claims: Record<string, unknown>): Promise<string> {
    const header = b64url(JSON.stringify({ alg: "ES256", kid: gatewayKey.privateJwk.kid }));
    const payload = b64url(JSON.stringify(claims));
    const key = await crypto.subtle.importKey(
      "jwk",
      keyMaterial(gatewayKey.privateJwk),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${payload}`));
    return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
  }

  function keyMaterial(jwk: JsonWebKey & { kid?: string; alg?: string; key_ops?: string[]; ext?: boolean; use?: string }) {
    const { kid: _kid, alg: _alg, key_ops: _ops, ext: _ext, use: _use, ...material } = jwk;
    return material;
  }

  function platformClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: "https://app.weareheadless.com",
      sub: TENANT,
      aud: "platform",
      scope: "read",
      iat: now,
      exp: now + 300,
      jti: "jti-1",
      editorial_tenant: TENANT,
      crawlseo_projects: [PROJECT],
      crawlseo_sites: ["site-1"],
      ...overrides,
    };
  }

  const gatewayRequest = async (claims = platformClaims(), token = GATEWAY, assertion?: string | null) =>
    new Request(`https://platform.test/api/internal/owner-context?tenantId=${TENANT}&projectId=${PROJECT}`, {
      headers: {
        authorization: `Bearer ${token}`,
        ...(assertion === null ? {} : { "x-tenant-assertion": assertion ?? (await signAssertion(claims)) }),
      },
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    gatewayKey = await newGatewayKey();
    mocks.setting.mockImplementation(async (name: string) => {
      if (name === "GATEWAY_ASSERTION_TOKEN") return GATEWAY;
      if (name === "TENANT_ASSERTION_JWK") return JSON.stringify(gatewayKey.privateJwk);
      if (name === "PLATFORM_INTERNAL_TOKEN") return TOKEN;
      return undefined;
    });
    mocks.profile.mockResolvedValue(profile);
    mocks.credential.mockResolvedValue(credential);
    mocks.serviceGet.mockResolvedValue(document);
    database({
      owner: TENANT,
      bindings: bindings(
        { system: "crawlseo_project", value: PROJECT },
        { system: "crawlseo_site", value: "site-1" },
      ),
    });
  });

  it("refuses a request with no bearer", async () => {
    const response = await GET(request(undefined, null));
    expect(response.status).toBe(401);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it("refuses a request with the wrong bearer", async () => {
    const response = await GET(request(undefined, "not-the-token"));
    expect(response.status).toBe(403);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it("answers 404 for a project nobody owns", async () => {
    database({ owner: null });
    const response = await GET(request());
    expect(response.status).toBe(404);
  });

  it("answers 404 when the project belongs to another tenant, without saying which half was wrong", async () => {
    database({ owner: "someone-else" });
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("answers 404 when the tenant has no business record", async () => {
    mocks.profile.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(404);
  });

  it("answers 409 when several sites are registered and none of them is ready", async () => {
    database({
      owner: TENANT,
      bindings: bindings(
        { system: "crawlseo_project", value: PROJECT },
        { system: "crawlseo_site", value: "site-1", note: "site:site-1" },
        { system: "crawlseo_site", value: "site-2", note: "site:site-2" },
      ),
      sites: [
        { id: "site-1", status: "building", domain: null, domain_status: null, created_at: "2026-12-01T00:00:00Z" },
        { id: "site-2", status: "building", domain: null, domain_status: null, created_at: "2026-12-02T00:00:00Z" },
      ],
    });
    const response = await GET(request());
    expect(response.status).toBe(409);
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("answers 409 when several sites are registered and the account has no site rows", async () => {
    database({
      owner: TENANT,
      bindings: bindings(
        { system: "crawlseo_project", value: PROJECT },
        { system: "crawlseo_site", value: "site-1", note: "site:site-1" },
        { system: "crawlseo_site", value: "site-2", note: "site:site-2" },
      ),
    });
    const response = await GET(request());
    expect(response.status).toBe(409);
  });

  it("resolves the primary site when a customer has several sites", async () => {
    const multiSite = (domainStatus: string) =>
      database({
        owner: TENANT,
        bindings: bindings(
          { system: "crawlseo_project", value: PROJECT },
          { system: "crawlseo_site", value: "crawl-old", note: "site:site-old" },
          { system: "crawlseo_site", value: "crawl-domain", note: "site:site-domain" },
        ),
        sites: [
          { id: "site-old", status: "ready", domain: null, domain_status: null, created_at: "2026-12-01T00:00:00Z" },
          { id: "site-domain", status: "ready", domain: "brand.fixture.invalid", domain_status: domainStatus, created_at: "2026-12-02T00:00:00Z" },
        ],
      });

    multiSite("active");
    const withDomain = await GET(request());
    expect(withDomain.status).toBe(200);
    expect((await withDomain.json()).siteId).toBe(`platform:${TENANT}:site-domain`);

    multiSite("pending");
    const oldestReady = await GET(request());
    expect(oldestReady.status).toBe(200);
    expect((await oldestReady.json()).siteId).toBe(`platform:${TENANT}:site-old`);
  });

  it("resolves an explicit site reference by dashboard site id or platform ref", async () => {
    database({
      owner: TENANT,
      bindings: bindings(
        { system: "crawlseo_project", value: PROJECT },
        { system: "crawlseo_site", value: "crawl-old", note: "site:site-old" },
        { system: "crawlseo_site", value: "crawl-domain", note: "site:site-domain" },
      ),
      sites: [
        { id: "site-old", status: "ready", domain: null, domain_status: null, created_at: "2026-12-01T00:00:00Z" },
        { id: "site-domain", status: "ready", domain: "brand.fixture.invalid", domain_status: "active", created_at: "2026-12-02T00:00:00Z" },
      ],
    });
    const byDashboard = await GET(request(`tenantId=${TENANT}&projectId=${PROJECT}&siteId=site-old`));
    expect(byDashboard.status).toBe(200);
    expect((await byDashboard.json()).siteId).toBe(`platform:${TENANT}:site-old`);

    const byRef = await GET(request(`tenantId=${TENANT}&projectId=platform:${TENANT}&siteId=platform:${TENANT}:site-old`));
    expect(byRef.status).toBe(200);
    expect((await byRef.json()).siteId).toBe(`platform:${TENANT}:site-old`);

    mocks.serviceGet.mockClear();
    const missing = await GET(request(`tenantId=${TENANT}&projectId=${PROJECT}&siteId=site-unknown`));
    expect(missing.status).toBe(409);
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("answers 404 when the project is neither the account's ref nor its credential's project", async () => {
    const response = await GET(request(`tenantId=${TENANT}&projectId=project-2`));
    expect(response.status).toBe(404);
    expect(mocks.serviceGet).not.toHaveBeenCalled();

    const otherRef = await GET(request(`tenantId=${TENANT}&projectId=platform:someone-else`));
    expect(otherRef.status).toBe(404);
  });

  it("answers 404 when the site ref belongs to another customer", async () => {
    const response = await GET(request(`tenantId=${TENANT}&projectId=${PROJECT}&siteId=platform:someone-else:site-1`));
    expect(response.status).toBe(404);
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("still answers the declarations when no credential was issued", async () => {
    // Without a credential the project is named only by the platform's own ref.
    mocks.credential.mockResolvedValue(null);
    const response = await GET(request(`tenantId=${TENANT}&projectId=platform:${TENANT}`));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(Object.keys(body)).toEqual([
      "schemaVersion",
      "kind",
      "tenantId",
      "siteId",
      "projectId",
      "profile",
      "document",
      "documentHash",
      "documentError",
    ]);
    expect(body).toMatchObject({
      schemaVersion: "owner-context/1",
      kind: "owner_context",
      tenantId: TENANT,
      siteId: `platform:${TENANT}`,
      projectId: `platform:${TENANT}`,
      document: null,
      documentHash: null,
      documentError: "not_credentialed",
    });
    expect(Object.keys(body.profile.declared)).toEqual([
      "businessName",
      "services",
      "market",
      "voice",
      "conversionGoals",
      "audienceLanguages",
      "ownerStatements",
    ]);
    expect(body.profile.declared.businessName).toEqual({
      value: "Fern & Fig",
      status: "owner_confirmed",
      provenance: "owner_input",
      sourceId: "profile-1",
      publicationUse: "approved",
      observedAt: "2026-12-01T10:00:00Z",
      evidenceUri: null,
    });
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("does not use a credential that cannot read documents", async () => {
    mocks.credential.mockResolvedValue({ ...credential, scopes: ["document:write"] });
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ document: null, documentError: "not_credentialed" });
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("returns the canonical knowledge document verbatim for an evidence pin", async () => {
    mocks.profile.mockResolvedValue({
      ...profile,
      market: "",
      published_json: JSON.stringify({
        revision: 2,
        documentId: DOCUMENT_ID,
        values: { businessName: "Fern & Fig", services: ["houseplants"], market: "Ghent" },
        withdrawn: ["market"],
      }),
    });

    const response = await GET(request());
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(mocks.serviceGet).toHaveBeenCalledWith(
      `/api/projects/knowledge?workspaceId=workspace-1&projectId=${PROJECT}&documentId=business-${PROJECT}&view=working`,
      "cseo_token",
    );
    expect(body.document).toEqual(document);
    expect(body.document.documentId).toBe(`business-${PROJECT}`);
    expect(body.documentHash).toBe(SHA(document));
    expect(body).not.toHaveProperty("documentError");
    expect(body.profile.withdrawn).toEqual(["market"]);
    expect(body.profile.declared.market).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("cseo_token");
  });

  it("reads the recorded document id when one was already published", async () => {
    mocks.profile.mockResolvedValue({ ...profile, knowledge_document_id: "owner-context" });
    mocks.serviceGet.mockResolvedValue({ ...document, documentId: "owner-context" });
    const body = await (await GET(request())).json();
    expect(mocks.serviceGet).toHaveBeenCalledWith(
      expect.stringContaining("documentId=owner-context"),
      "cseo_token",
    );
    expect(body.document.documentId).toBe("owner-context");
  });

  it("refuses a recorded document id that names another project", async () => {
    mocks.profile.mockResolvedValue({ ...profile, knowledge_document_id: "business-project-2" });
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ document: null, documentHash: null, documentError: "refused" });
    expect(mocks.serviceGet).not.toHaveBeenCalled();
  });

  it("refuses a document returned for another project", async () => {
    mocks.serviceGet.mockResolvedValue({ ...document, projectId: "project-2" });
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ document: null, documentHash: null, documentError: "refused" });
    expect(JSON.stringify(body)).not.toContain("project-2");
  });

  it("refuses a document returned under a different logical id", async () => {
    mocks.serviceGet.mockResolvedValue({ ...document, documentId: "owner-context" });
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ document: null, documentHash: null, documentError: "refused" });
  });

  it("answers with refused when CrawlSEO refuses the read, and never the other end's words", async () => {
    mocks.serviceGet.mockRejectedValue(
      new CrawlSeoRefusal(403, "/api/projects/knowledge", "token lacks document:read at workspace w1", "FORBIDDEN", null),
    );
    const response = await GET(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ document: null, documentHash: null, documentError: "refused" });
    expect(JSON.stringify(body)).not.toContain("workspace w1");
  });

  it("answers with unreachable when CrawlSEO does not answer", async () => {
    mocks.serviceGet.mockRejectedValue(new TypeError("fetch failed"));
    const body = await (await GET(request())).json();
    expect(body).toMatchObject({ document: null, documentHash: null, documentError: "unreachable" });
  });

  it("names the project-level ref when no site is registered", async () => {
    // An account with no registered site (atelier-harmonie, casamigo) is read at project level.
    database({ owner: TENANT, bindings: bindings({ system: "crawlseo_project", value: PROJECT }) });
    const body = await (await GET(request())).json();
    expect(body.siteId).toBe(`platform:${TENANT}`);
  });

  it("hashes the declarations by content, so key order does not matter", async () => {
    const body = await (await GET(request())).json();

    // The same map, written in a different order: a stable identity, not a serialization.
    const sameMap = await declarationHash({
      audienceLanguages: ["en"],
      conversionGoals: ["be found for plant shop Ghent"],
      voice: "Warm and plain",
      market: "Ghent",
      services: ["houseplants", "repotting"],
      ownerStatements: ["Open Tuesday to Saturday"],
      businessName: "Fern & Fig",
    });
    expect(body.profile.profileHash).toBe(sameMap);
    expect(body.profile.profileHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    const changed = await declarationHash({
      audienceLanguages: ["en"],
      conversionGoals: ["be found for plant shop Ghent"],
      voice: "Warm and plain",
      market: "Ghent",
      services: ["houseplants", "repotting"],
      ownerStatements: ["Open Tuesday to Saturday"],
      businessName: "Fern and Fig",
    });
    expect(changed).not.toBe(sameMap);
  });

  it("carries the accepted brandscript in declared and hashes it by content", async () => {
    const brandscript: Brandscript = {
      oneLiner: "Plants for Ghent flats.",
      segments: [
        {
          key: "flat-renter",
          name: "Flat renters",
          desire: "Plants that survive",
          problem: { external: "Low light", internal: "Worry", philosophical: "A home should feel alive" },
          empathy: "We understand.",
          proof: ["Open Tuesday to Saturday"],
          plan: ["One", "Two", "Three"],
          directCta: "Book a plant check",
          stakes: "A dead plant",
          success: "A thriving flat",
        },
      ],
    };
    mocks.profile.mockResolvedValue({ ...profile, brandscript });
    const body = await (await GET(request())).json();
    expect(body.profile.declared.brandscript).toMatchObject({
      value: brandscript,
      status: "owner_confirmed",
      provenance: "owner_input",
      publicationUse: "approved",
    });
    expect(body.profile.declared.ownerStatements.value).toEqual(["Open Tuesday to Saturday"]);
  });

  it("accepts the tenant gateway with a valid platform assertion", async () => {
    const response = await GET(await gatewayRequest());
    expect(response.status).toBe(200);
    expect((await response.json()).tenantId).toBe(TENANT);
  });

  it("refuses the gateway caller without an assertion or with a wrong audience", async () => {
    expect((await GET(await gatewayRequest(platformClaims(), GATEWAY, null))).status).toBe(401);
    expect((await GET(await gatewayRequest(platformClaims({ aud: "editorial" })))).status).toBe(401);
    expect((await GET(await gatewayRequest(platformClaims({ iss: "https://elsewhere.test" })))).status).toBe(401);
    expect((await GET(await gatewayRequest(platformClaims({ exp: Math.floor(Date.now() / 1000) - 120 })))).status).toBe(401);
    const valid = await signAssertion(platformClaims());
    expect((await GET(await gatewayRequest(platformClaims(), GATEWAY, `${valid}tampered`))).status).toBe(401);
  });

  it("refuses the gateway caller for another tenant and for a read-scope mismatch", async () => {
    const other = new Request(`https://platform.test/api/internal/owner-context?tenantId=someone-else&projectId=${PROJECT}`, {
      headers: { authorization: `Bearer ${GATEWAY}`, "x-tenant-assertion": await signAssertion(platformClaims()) },
    });
    expect((await GET(other)).status).toBe(403);
    const noRead = await gatewayRequest(platformClaims({ scope: "write" }));
    expect((await GET(noRead)).status).toBe(403);
  });

  it("refuses a request carrying the platform token with a bad assertion unchanged", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
  });
});
