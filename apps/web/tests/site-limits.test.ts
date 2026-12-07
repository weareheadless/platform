import { describe, expect, it } from "vitest";

import { SITE_ID } from "@platform/sites";

import { FREE_SITES_PER_ACCOUNT, freeSitesReached, randomHex4, siteIdFromName, slugForSiteId } from "@/lib/site-limits";

describe("site ids", () => {
  it("makes an id from the business name and four hex characters", () => {
    expect(siteIdFromName("My Bakery", "a1b2")).toBe("my-bakery-a1b2");
    expect(SITE_ID.test("my-bakery-a1b2")).toBe(true);
  });

  it("folds accents, collapses punctuation and trims the ends", () => {
    expect(slugForSiteId("  Café  Crème!! ")).toBe("cafe-creme");
    expect(siteIdFromName("Café Crème", "00ff")).toBe("cafe-creme-00ff");
  });

  it("falls back to 'site' when the name has nothing usable", () => {
    expect(siteIdFromName("!!!", "dead")).toBe("site-dead");
    expect(siteIdFromName("", "dead")).toBe("site-dead");
  });

  it("cuts a long name and still makes a valid id", () => {
    const id = siteIdFromName("A".repeat(80), "1234");
    expect(id).toBe(`${"a".repeat(24)}-1234`);
    expect(SITE_ID.test(id)).toBe(true);
    expect(id.length).toBeLessThanOrEqual(42);
  });

  it("always makes an id the platform accepts, whatever the name", () => {
    const names = ["Zoe's Flowers & Gifts", "1-800 Plumbers", "   ", "Éé", "Ünïcödé Café", "a", "Ünïcödé Café"];
    for (const name of names) {
      const id = siteIdFromName(name);
      expect(SITE_ID.test(id), `${name} → ${id}`).toBe(true);
    }
  });

  it("randomHex4 is four lowercase hex characters", () => {
    for (let i = 0; i < 20; i += 1) expect(randomHex4()).toMatch(/^[0-9a-f]{4}$/);
  });
});

describe("free-site cap", () => {
  it("allows up to three free sites and refuses the next one", () => {
    expect(freeSitesReached(0, false)).toBe(false);
    expect(freeSitesReached(FREE_SITES_PER_ACCOUNT - 1, false)).toBe(false);
    expect(freeSitesReached(FREE_SITES_PER_ACCOUNT, false)).toBe(true);
    expect(freeSitesReached(9, false)).toBe(true);
  });

  it("never refuses the operator", () => {
    expect(freeSitesReached(0, true)).toBe(false);
    expect(freeSitesReached(99, true)).toBe(false);
  });
});
