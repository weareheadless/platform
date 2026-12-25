import { beforeEach, describe, expect, it } from "vitest";

import { BRANDSCRIPT_LIMITS, cleanBrandscript, readProfile, saveProfile, type Brandscript } from "@/lib/profile";
import { seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";
import type { TestD1 } from "./fixtures/fake-d1";

function segment(overrides: Record<string, unknown> = {}) {
  return {
    key: "flat-renter",
    name: "Flat renters",
    desire: "Plants that survive",
    problem: { external: "Low light", internal: "Worry", philosophical: "A home should feel alive" },
    villain: "Low light",
    empathy: "We understand.",
    proof: ["Open Tuesday to Saturday"],
    plan: ["One", "Two", "Three"],
    directCta: "Book a plant check",
    transitionalCta: "Read the guide",
    stakes: "A dead plant",
    success: "A thriving flat",
    searchStages: ["low light plants"],
    ...overrides,
  };
}

function brandscript(overrides: Record<string, unknown> = {}): Brandscript {
  return {
    oneLiner: "Plants for Ghent flats.",
    segments: [segment()],
    ...overrides,
  } as Brandscript;
}

describe("brandscript on the business profile", () => {
  let sqlite: ReturnType<typeof testDatabase>["sqlite"];
  let database: TestD1;

  beforeEach(() => {
    const made = testDatabase();
    sqlite = made.sqlite;
    database = made.database;
    seedCustomer(sqlite, "customer-1");
    seedProfile(sqlite, "customer-1", "ready", 1);
  });

  it("cleans and caps the contract shape and rejects an incomplete plan", () => {
    const cleaned = cleanBrandscript({
      oneLiner: `  ${"a".repeat(BRANDSCRIPT_LIMITS.oneLiner + 20)}  `,
      segments: [
        segment({
          name: `  ${"n".repeat(BRANDSCRIPT_LIMITS.name + 20)}  `,
          proof: Array.from({ length: 20 }, (_, index) => `Proof ${index}`),
          searchStages: Array.from({ length: 20 }, (_, index) => `Stage ${index}`),
        }),
        segment({ key: "second" }),
        segment({ key: "third" }),
        segment({ key: "fourth" }),
      ],
    });
    expect(cleaned).not.toBeNull();
    expect(cleaned!.oneLiner).toHaveLength(BRANDSCRIPT_LIMITS.oneLiner);
    expect(cleaned!.segments).toHaveLength(BRANDSCRIPT_LIMITS.segments);
    expect(cleaned!.segments.map((entry) => entry.key)).toEqual(["flat-renter", "second", "third", "fourth"]);
    expect(cleaned!.segments[0]!.name).toHaveLength(BRANDSCRIPT_LIMITS.name);
    expect(cleaned!.segments[0]!.proof).toHaveLength(BRANDSCRIPT_LIMITS.proof);
    expect(cleaned!.segments[0]!.searchStages).toHaveLength(BRANDSCRIPT_LIMITS.searchStages);

    const capped = cleanBrandscript({
      oneLiner: "Plants for Ghent flats.",
      segments: ["one", "two", "three", "four", "five"].map((key) => segment({ key })),
    });
    expect(capped?.segments.map((entry) => entry.key)).toEqual(["one", "two", "three", "four"]);

    expect(cleanBrandscript({ ...brandscript(), segments: [segment({ plan: ["One", "Two"] })] })).toBeNull();
    expect(cleanBrandscript({ ...brandscript(), segments: [segment({ name: "" })] })).toBeNull();
    expect(cleanBrandscript({ oneLiner: "", segments: [segment()] })).toBeNull();
    expect(cleanBrandscript(null)).toBeNull();
  });

  it("saves, reads back and clears a brandscript", async () => {
    const value = brandscript();
    const saved = await saveProfile(database, "profile-customer-1", { brandscript: value });
    expect(saved?.brandscript).toEqual(value);
    expect((await readProfile(database, "customer-1"))?.brandscript).toEqual(value);

    const cleared = await saveProfile(database, "profile-customer-1", { brandscript: null });
    expect(cleared?.brandscript).toBeNull();
    expect((await readProfile(database, "customer-1"))?.brandscript).toBeNull();
  });

  it("refuses to store an invalid brandscript without touching the saved one", async () => {
    const value = brandscript();
    await saveProfile(database, "profile-customer-1", { brandscript: value });
    await expect(
      saveProfile(database, "profile-customer-1", {
        brandscript: { ...value, segments: [{ ...value.segments[0]!, plan: ["One", "Two"] }] } as unknown as Brandscript,
      }),
    ).rejects.toThrow("story");
    expect((await readProfile(database, "customer-1"))?.brandscript).toEqual(value);
  });
});
