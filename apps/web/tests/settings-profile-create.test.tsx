import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { seedCustomer, testDatabase, type TestD1 } from "./fixtures/fake-d1";

const state = vi.hoisted(() => ({
  database: null as unknown,
  synced: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ role: "owner" }), readCustomerIdentity: async () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/context-sync", () => ({
  syncProfile: async (_database: unknown, _customerId: string, profile: { id: string }) => {
    state.synced.push(profile.id);
    return { state: "not-connected", knowledge: { state: "not-connected", revision: null } };
  },
}));
vi.mock("@/lib/crawlseo", () => ({ crawlseoConfigured: async () => false, readSiteContext: async () => null }));
vi.mock("@/lib/owner-context", () => ({ readDraftBrandscript: async () => null }));
vi.mock("@/lib/plain", () => ({ LANES: {}, friendlySchedule: (value: string | null) => value }));
vi.mock("@/lib/views", () => ({ readBindings: async () => [] }));
vi.mock("@/lib/tenant-provisioning", () => ({ readTenantProvisioning: async () => [] }));
vi.mock("@/lib/crawlseo-refs", () => ({ readCrawlseoRefs: async () => ({ site: () => null }) }));
vi.mock("@/components/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));
vi.mock("@/components/record-cta", () => ({ RecordCta: () => null }));
vi.mock("@/components/brandscript-form", () => ({ BrandscriptForm: () => null }));
vi.mock("@/app/c/[customerId]/site/new/actions", () => ({
  createSiteFromProfileAction: vi.fn(),
  intakeFinishAction: vi.fn(),
  intakePhotoAction: vi.fn(),
  intakeRemovePhotoAction: vi.fn(),
  intakeReplyAction: vi.fn(),
}));
vi.mock("@/app/c/[customerId]/opportunities/site-actions", () => ({
  retrySiteAction: vi.fn(),
  createSiteAction: vi.fn(),
}));
vi.mock("@/components/refresh-while", () => ({ RefreshWhile: () => null }));
vi.mock("@/components/start-creating", () => ({ StartCreating: () => null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import { saveBusinessProfileAction, saveBrandscriptAction } from "@/app/c/[customerId]/settings/actions";
import SettingsPage from "@/app/c/[customerId]/settings/page";
import { readProfile } from "@/lib/profile";

const CUSTOMER = "new-disposable-account";

function profileForm(values: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return form;
}

const draftStory = {
  "brandscript.oneLiner": "A story for the disposable account.",
  "segments.0.name": "Local customers",
  "segments.0.desire": "A reliable service",
  "segments.0.problem.external": "They cannot find a trustworthy option.",
  "segments.0.problem.internal": "They worry about choosing wrong.",
  "segments.0.problem.philosophical": "Good work should be easy to find.",
  "segments.0.empathy": "We understand the worry.",
  "segments.0.plan.0": "Ask for a quote",
  "segments.0.plan.1": "Confirm the work",
  "segments.0.plan.2": "Get it done",
  "segments.0.directCta": "Book a repair",
  "segments.0.stakes": "A broken thing stays broken.",
  "segments.0.success": "The thing works again.",
};

describe("Settings creates the business profile row when the account has none", () => {
  let sqlite: ReturnType<typeof testDatabase>["sqlite"];
  let database: TestD1;

  beforeEach(() => {
    vi.clearAllMocks();
    state.synced = [];
    const made = testDatabase();
    sqlite = made.sqlite;
    database = made.database;
    state.database = database;
    seedCustomer(sqlite, CUSTOMER);
  });

  it("renders the empty profile form on Settings before any row exists", async () => {
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ customerId: CUSTOMER }) }));
    expect(html).toContain('name="name"');
    expect(html).toContain('name="services"');
    expect(html).toContain("Save profile");
    expect(html).toContain("Not saved yet");
  });

  it("creates a profile through createProfile on Save and persists every field", async () => {
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM business_profiles").get()).toEqual({ n: 0 });

    await saveBusinessProfileAction(
      CUSTOMER,
      profileForm({
        name: "Disposable Proof",
        services: "First service\nSecond service",
        audience: "Local people",
        market: "Halifax",
        brand_voice: "Plain and direct",
        goals: "Book a repair",
        facts: "Open weekdays",
      }),
    );

    const rows = sqlite.prepare("SELECT * FROM business_profiles WHERE customer_id = ?").all(CUSTOMER) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0]!.name).toBe("Disposable Proof");
    expect(rows[0]!.services_json).toBe(JSON.stringify(["First service", "Second service"]));
    expect(rows[0]!.audience).toBe("Local people");
    expect(rows[0]!.market).toBe("Halifax");
    expect(rows[0]!.brand_voice).toBe("Plain and direct");
    expect(rows[0]!.goals_json).toBe(JSON.stringify(["Book a repair"]));
    expect(rows[0]!.facts_json).toBe(JSON.stringify(["Open weekdays"]));
    expect(state.synced).toEqual([rows[0]!.id]);

    const saved = await readProfile(database, CUSTOMER);
    expect(saved?.name).toBe("Disposable Proof");
  });

  it("updates the existing row on the next Save rather than creating another", async () => {
    await saveBusinessProfileAction(CUSTOMER, profileForm({ name: "First Name", services: "One" }));
    const first = sqlite.prepare("SELECT id FROM business_profiles WHERE customer_id = ?").get(CUSTOMER) as { id: string };
    await saveBusinessProfileAction(CUSTOMER, profileForm({ name: "Second Name", services: "Two" }));
    const rows = sqlite.prepare("SELECT id, name FROM business_profiles WHERE customer_id = ?").all(CUSTOMER) as Array<{ id: string; name: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ id: first.id, name: "Second Name" });
  });

  it("also creates the row when the first save is an accepted story", async () => {
    await saveBrandscriptAction(CUSTOMER, profileForm(draftStory));
    const rows = sqlite.prepare("SELECT brandscript_json FROM business_profiles WHERE customer_id = ?").all(CUSTOMER) as Array<{ brandscript_json: string | null }>;
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.brandscript_json!)).toMatchObject({ oneLiner: "A story for the disposable account." });
  });
});
