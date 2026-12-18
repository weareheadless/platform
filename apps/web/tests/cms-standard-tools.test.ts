import { describe, expect, it } from "vitest";

import { FORBIDDEN_CMS_COLLECTIONS, refuseNonCollectionWrite, sanitizeEmdashAgentCall } from "@/lib/site-connector";

/**
 * SITE-STANDARD enforcement: the webmaster's CMS tools refuse to create or change page-text,
 * design/theme or code entries. Those are code, edited in the site repository and released
 * through preview and the owner's press; collections stay collection entries.
 */
describe("CMS tools refuse non-collection writes", () => {
  it("names only pages, theme and code as forbidden", () => {
    expect([...FORBIDDEN_CMS_COLLECTIONS].sort()).toEqual(["code", "pages", "theme"]);
  });

  it("refuses every write tool for pages, theme and code", () => {
    for (const collection of ["pages", "theme", "code"]) {
      for (const tool of ["content_create", "content_update", "content_duplicate", "content_publish", "content_unpublish"]) {
        expect(() => refuseNonCollectionWrite(tool, { collection, id: "site", data: {} })).toThrow(/not a CMS collection/);
        expect(() => sanitizeEmdashAgentCall(tool, { collection, id: "site", data: {} })).toThrow(/not a CMS collection/);
      }
    }
  });

  it("allows collection writes and reads", () => {
    for (const collection of ["products", "posts", "faqs", "testimonials", "listings", "places", "signals", "datasets"]) {
      expect(() => refuseNonCollectionWrite("content_create", { collection, data: {} })).not.toThrow();
      expect(() => sanitizeEmdashAgentCall("content_create", { collection, data: {} })).not.toThrow();
    }
    expect(() => refuseNonCollectionWrite("content_list", { collection: "pages", limit: 100 })).not.toThrow();
  });
});
