import { describe, expect, it } from "vitest";

import { customerKeyResolver } from "@/lib/ingest-customer-key";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

describe("ingest customer key", () => {
  it("takes the platform's own id wherever a source gives it, and looks up only issued ids", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "cust-1");
    seedCustomer(sqlite, "cust-2");
    seedBinding(sqlite, "cust-2", "wix_site", "wix-meta-1");
    const resolve = await customerKeyResolver(database);

    expect(resolve({ system: "customer", value: "cust-1" })).toBe("cust-1");
    expect(resolve({ system: "customer", value: "unknown" })).toBeNull();
    expect(resolve({ system: "crawlseo_project", value: "platform:cust-1" })).toBe("cust-1");
    expect(resolve({ system: "crawlseo_site", value: "platform:cust-1:site-9" })).toBe("cust-1");
    expect(resolve({ system: "crawlseo_site", value: "platform:gone" })).toBeNull();
    expect(resolve({ system: "wix_site", value: "wix-meta-1" })).toBe("cust-2");
    expect(resolve({ system: "cicero_brand", value: "cust-2" })).toBe("cust-2");
    expect(resolve({ system: "cicero_brand", value: "cmuriqdgv00m8oyqfit3vbvbw" })).toBeNull();
    expect(resolve({ system: "crawlseo_project", value: "cmproject" })).toBeNull();
  });
});
