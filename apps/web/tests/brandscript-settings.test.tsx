import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown,
  draft: null as unknown,
  postCalls: [] as { path: string; body: unknown }[],
  servicePostCalls: [] as { path: string; body: Record<string, unknown> }[],
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ role: "owner" }), readCustomerIdentity: async () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/project-credentials", () => ({
  readProjectCredential: async (_database: unknown, projectId: string) => ({
    projectId,
    workspaceId: "workspace-1",
    token: "cseo_token",
    scopes: ["document:read", "document:write"],
    issuedAt: "2026-12-01T00:00:00Z",
  }),
  // The credential CrawlSEO issued for the account's project, found by the customer id.
  readCustomerCredential: async () => ({
    projectId: "project-1",
    workspaceId: "workspace-1",
    token: "cseo_token",
    scopes: ["document:read", "document:write"],
    issuedAt: "2026-12-01T00:00:00Z",
  }),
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
  return {
    CrawlSeoRefusal,
    crawlseoConfigured: async () => false,
    readSiteContext: async () => null,
    crawlseoPost: async (path: string, body: unknown) => {
      state.postCalls.push({ path, body });
      return { siteId: "site-1" };
    },
    crawlseoServicePost: async (path: string, body: Record<string, unknown>) => {
      state.servicePostCalls.push({ path, body });
      return {
        workspaceId: "workspace-1",
        projectId: "project-1",
        documentId: "business-project-1",
        revision: 2,
        acceptedRevision: 1,
        state: "working",
      };
    },
    crawlseoServiceGet: async () => state.draft,
  };
});
vi.mock("@/components/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));
vi.mock("@/components/refresh-while", () => ({ RefreshWhile: () => null }));
vi.mock("@/components/start-creating", () => ({ StartCreating: () => null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import { saveBrandscriptAction } from "@/app/c/[customerId]/settings/actions";
import SettingsPage from "@/app/c/[customerId]/settings/page";
import { readProfile } from "@/lib/profile";
import { seedBinding, seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";
import type { TestD1 } from "./fixtures/fake-d1";

const CUSTOMER = "customer-1";
const PROJECT = "project-1";
const DOCUMENT_ID = `business-${PROJECT}`;

const draftBrandscript = {
  oneLiner: "Draft line about plants for flats.",
  segments: [
    {
      key: "flat-renter",
      name: "Flat renters",
      desire: "Plants that survive a dark flat",
      problem: {
        external: "Little daylight",
        internal: "They feel like plants always die",
        philosophical: "A rented flat still deserves to feel alive",
      },
      villain: "Low light",
      empathy: "We understand how discouraging it is.",
      proof: ["Open Tuesday to Saturday"],
      plan: ["Send a photo", "We pick three plants", "Care advice at the shop"],
      directCta: "Book a plant check",
      transitionalCta: "Read our low-light guide",
      stakes: "Another plant dying on the windowsill",
      success: "A flat full of plants that keep growing",
      searchStages: ["low light houseplants"],
    },
  ],
};

const draftDocument = {
  schemaVersion: "business-knowledge/1",
  kind: "business_document",
  workspaceId: "workspace-1",
  projectId: PROJECT,
  documentId: DOCUMENT_ID,
  revision: 3,
  acceptedRevision: 1,
  state: "working",
  updatedAt: "2026-12-20T10:00:00Z",
  fields: {
    brandscript: {
      value: draftBrandscript,
      provenance: {
        kind: "ai_observation",
        sourceId: "draft-1",
        originSystem: "crawlseo",
        originRecordId: "project-1",
        originRevision: 3,
        actor: { type: "model", id: "drafter" },
        status: "assumed",
        recordedAt: "2026-12-20T10:00:00Z",
        observedAt: "2026-12-20T10:00:00Z",
        evidenceUri: null,
      },
      publicationUse: "internal_only",
    },
  },
};

function brandscriptForm(brandscript: typeof draftBrandscript): FormData {
  const form = new FormData();
  form.set("brandscript.oneLiner", brandscript.oneLiner);
  brandscript.segments.forEach((segment, index) => {
    const at = `segments.${index}.`;
    form.set(`${at}key`, segment.key);
    form.set(`${at}name`, segment.name);
    form.set(`${at}desire`, segment.desire);
    form.set(`${at}problem.external`, segment.problem.external);
    form.set(`${at}problem.internal`, segment.problem.internal);
    form.set(`${at}problem.philosophical`, segment.problem.philosophical);
    form.set(`${at}villain`, segment.villain ?? "");
    form.set(`${at}empathy`, segment.empathy);
    form.set(`${at}proof`, segment.proof.join("\n"));
    segment.plan.forEach((step, stepIndex) => form.set(`${at}plan.${stepIndex}`, step));
    form.set(`${at}directCta`, segment.directCta);
    form.set(`${at}transitionalCta`, segment.transitionalCta ?? "");
    form.set(`${at}stakes`, segment.stakes);
    form.set(`${at}success`, segment.success);
    form.set(`${at}searchStages`, (segment.searchStages ?? []).join("\n"));
  });
  return form;
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  vi.clearAllMocks();
  state.postCalls = [];
  state.servicePostCalls = [];
  state.draft = draftDocument;
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  seedCustomer(sqlite, CUSTOMER);
  seedBinding(sqlite, CUSTOMER, "crawlseo_project", PROJECT);
  seedBinding(sqlite, CUSTOMER, "crawlseo_site", "site-1");
  seedProfile(sqlite, CUSTOMER, "ready", 1);
  sqlite
    .prepare(
      `UPDATE business_profiles
          SET name = 'Fern & Fig', language = 'en', audience = 'People in Ghent who live in flats',
              market = 'Ghent', brand_voice = 'Warm and plain',
              services_json = '["houseplants","repotting"]', goals_json = '["Book a plant check"]',
              facts_json = '["Open Tuesday to Saturday"]', brief = 'A plant shop in Ghent.',
              published_json = ?, knowledge_document_id = ?, knowledge_revision = 1,
              knowledge_state = 'published', knowledge_published_at = '2026-12-01T10:00:00Z'
        WHERE customer_id = ?`,
    )
    .run(
      JSON.stringify({
        revision: 1,
        documentId: DOCUMENT_ID,
        values: {
          businessName: "Fern & Fig",
          services: ["houseplants", "repotting"],
          market: "Ghent",
          voice: "Warm and plain",
          conversionGoals: ["Book a plant check"],
          audienceLanguages: ["en"],
        },
        withdrawn: [],
      }),
      DOCUMENT_ID,
      CUSTOMER,
    );
});

describe("Settings — Your customers and story", () => {
  it("shows CrawlSEO's draft marked as a draft, without saving it to the profile", async () => {
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));
    expect(html).toContain("Your customers and story");
    expect(html).toContain("Draft from CrawlSEO");
    expect(html).toContain("Accept story");
    expect(html).toContain("Draft line about plants for flats.");
    expect(html).toContain("Proof they can check");
    expect(html).toContain("Each line must be true and something a customer can check.");
    expect(html).not.toContain("Save story");
    expect((await readProfile(state.database as TestD1, CUSTOMER))?.brandscript).toBeNull();
  });

  it("accepts an edited draft into the profile, opens revision 2 and publishes both fields with owner provenance", async () => {
    const edited = {
      ...draftBrandscript,
      oneLiner: "Plants chosen for the light in your Ghent flat.",
      segments: [
        {
          ...draftBrandscript.segments[0]!,
          desire: "Plants that actually stay alive",
          proof: ["Open Tuesday to Saturday", "Repotting done in the shop"],
        },
      ],
    };
    await saveBrandscriptAction(CUSTOMER, brandscriptForm(edited));

    const saved = await readProfile(state.database as TestD1, CUSTOMER);
    expect(saved?.brandscript).toEqual(edited);
    expect(saved?.revision).toBe(2);
    expect(saved?.knowledge_state).toBe("published");
    expect(saved?.knowledge_revision).toBe(2);

    // The flat projection still goes out on the same save.
    expect(state.postCalls).toHaveLength(1);
    expect(state.postCalls[0]?.path).toBe("/api/internal/platform/sites/platform%3Acustomer-1/context");

    // The knowledge write carries the brandscript and ownerStatements, both owner-confirmed.
    expect(state.servicePostCalls).toHaveLength(1);
    const body = state.servicePostCalls[0]!.body;
    expect(body).toMatchObject({
      schemaVersion: "business-knowledge/1",
      kind: "document_write",
      projectId: PROJECT,
      documentId: DOCUMENT_ID,
      expectedRevision: 1,
    });
    const changes = body.changes as Record<string, { value: unknown; provenance: Record<string, unknown>; publicationUse: string }>;
    expect(Object.keys(changes).sort()).toEqual(["brandscript", "ownerStatements"]);
    expect(changes.brandscript?.value).toEqual(edited);
    expect(changes.ownerStatements?.value).toEqual(["Open Tuesday to Saturday"]);
    for (const fact of [changes.brandscript, changes.ownerStatements]) {
      expect(fact?.publicationUse).toBe("approved");
      expect(fact?.provenance).toMatchObject({
        kind: "owner_input",
        originSystem: "weareheadless",
        originRecordId: saved?.id,
        originRevision: 2,
        actor: { type: "owner", id: CUSTOMER },
        status: "owner_confirmed",
      });
    }

    // After acceptance Settings shows the owner's version, no longer marked as a draft.
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));
    expect(html).toContain("Plants chosen for the light in your Ghent flat.");
    expect(html).toContain("Save story");
    expect(html).not.toContain("Draft from CrawlSEO");
    expect(html).not.toContain("Accept story");
  });

  it("reorders segments, saves and publishes the new order with owner provenance", async () => {
    const flatRenter = draftBrandscript.segments[0]!;
    const firstTimeBuyer = {
      ...flatRenter,
      key: "first-time-buyer",
      name: "First-time buyers",
      desire: "A home that feels finished",
      directCta: "Book a first-home visit",
    };
    const original = { ...draftBrandscript, segments: [flatRenter, firstTimeBuyer] };
    const publishedBefore = {
      revision: 1,
      documentId: DOCUMENT_ID,
      values: {
        businessName: "Fern & Fig",
        services: ["houseplants", "repotting"],
        market: "Ghent",
        voice: "Warm and plain",
        conversionGoals: ["Book a plant check"],
        audienceLanguages: ["en"],
        ownerStatements: ["Open Tuesday to Saturday"],
        brandscript: original,
      },
      withdrawn: [],
    };
    sqlite
      .prepare(
        `UPDATE business_profiles SET brandscript_json = ?, published_json = ? WHERE customer_id = ?`,
      )
      .run(JSON.stringify(original), JSON.stringify(publishedBefore), CUSTOMER);

    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));
    expect(html).toContain("Top priority");
    expect(html).toContain('aria-label="Move First-time buyers up to priority 1"');
    expect(html).toContain('aria-label="Move Flat renters down to priority 2"');
    expect(html.indexOf("Flat renters")).toBeLessThan(html.indexOf("First-time buyers"));

    const reordered = { ...original, segments: [firstTimeBuyer, flatRenter] };
    await saveBrandscriptAction(CUSTOMER, brandscriptForm(reordered));

    const saved = await readProfile(state.database as TestD1, CUSTOMER);
    expect(saved?.brandscript?.segments.map((segment) => segment.key)).toEqual(["first-time-buyer", "flat-renter"]);
    expect(saved?.revision).toBe(2);
    expect(saved?.knowledge_state).toBe("published");
    expect(saved?.knowledge_revision).toBe(2);

    expect(state.servicePostCalls).toHaveLength(1);
    const body = state.servicePostCalls[0]!.body;
    expect(body.expectedRevision).toBe(1);
    const changes = body.changes as Record<string, { value: unknown; provenance: Record<string, unknown>; publicationUse: string }>;
    expect(Object.keys(changes)).toEqual(["brandscript"]);
    expect(changes.brandscript?.value).toEqual(reordered);
    expect((changes.brandscript?.value as typeof reordered).segments.map((segment) => segment.key)).toEqual([
      "first-time-buyer",
      "flat-renter",
    ]);
    expect(changes.brandscript?.publicationUse).toBe("approved");
    expect(changes.brandscript?.provenance).toMatchObject({
      kind: "owner_input",
      originSystem: "weareheadless",
      originRecordId: saved?.id,
      originRevision: 2,
      actor: { type: "owner", id: CUSTOMER },
      status: "owner_confirmed",
    });
  });

  it("saves, shows and publishes a four-segment story", async () => {
    const base = draftBrandscript.segments[0]!;
    const four = {
      ...draftBrandscript,
      segments: [
        base,
        { ...base, key: "second-buyer", name: "Second buyers", desire: "A second customer desire" },
        { ...base, key: "third-buyer", name: "Third buyers", desire: "A third customer desire" },
        { ...base, key: "fourth-buyer", name: "Fourth buyers", desire: "A fourth customer desire" },
      ],
    };
    await saveBrandscriptAction(CUSTOMER, brandscriptForm(four));
    const saved = await readProfile(state.database as TestD1, CUSTOMER);
    expect(saved?.brandscript?.segments.map((entry) => entry.key)).toEqual([
      "flat-renter",
      "second-buyer",
      "third-buyer",
      "fourth-buyer",
    ]);
    expect(state.servicePostCalls).toHaveLength(1);
    const body = state.servicePostCalls[0]!.body;
    const changes = body.changes as Record<string, { value: unknown }>;
    expect((changes.brandscript?.value as typeof four).segments).toHaveLength(4);

    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));
    expect(html).toContain("Customer 4");
    expect(html).toContain("Fourth buyers");
    expect(html).not.toContain("Add another customer");
  });

  it("keeps the owner's version editable after acceptance", async () => {
    await saveBrandscriptAction(CUSTOMER, brandscriptForm(draftBrandscript));
    const edited = {
      ...draftBrandscript,
      oneLiner: "Second edit of the story.",
    };
    await saveBrandscriptAction(CUSTOMER, brandscriptForm(edited));
    const saved = await readProfile(state.database as TestD1, CUSTOMER);
    expect(saved?.brandscript?.oneLiner).toBe("Second edit of the story.");
    expect(saved?.revision).toBe(3);
    const lastBody = state.servicePostCalls.at(-1)!.body;
    const changes = lastBody.changes as Record<string, unknown>;
    expect(Object.keys(changes)).toEqual(["brandscript"]);
  });
});
