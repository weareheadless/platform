import { describe, expect, it } from "vitest";

import { IngestBody, RunInput } from "@platform/contracts/ingest";

const run = {
  sourceRef: "invocation:atelier",
  lane: "social" as const,
  customerKey: { system: "cicero_brand", value: "cmulsoosk000uoyqfntc58hx5" },
  stage: "cycle",
  status: "failed" as const,
  errorCode: "CICERO_REFUSED",
  errorDetail: "assets: []",
};

describe("ingest contract", () => {
  it("accepts a run as the collector builds it and defaults the trigger", () => {
    const parsed = RunInput.parse(run);
    expect(parsed.trigger).toBe("unknown");
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.costMicros).toBeUndefined();
  });

  it("refuses a lane or a status the ledger does not have", () => {
    expect(RunInput.safeParse({ ...run, lane: "email" }).success).toBe(false);
    expect(RunInput.safeParse({ ...run, status: "ok" }).success).toBe(false);
  });

  it("caps a batch at 500 runs and requires a source", () => {
    expect(IngestBody.safeParse({ source: "journal:social-cycle", runs: [run] }).success).toBe(true);
    expect(IngestBody.safeParse({ source: "", runs: [run] }).success).toBe(false);
    const many = Array.from({ length: 501 }, (_, index) => ({ ...run, sourceRef: `x:${index}` }));
    expect(IngestBody.safeParse({ source: "journal:social-cycle", runs: many }).success).toBe(false);
  });

  it("accepts a null live check and a 301 with a location", () => {
    const parsed = RunInput.parse({
      ...run,
      status: "succeeded",
      artifacts: [
        { kind: "url", url: "https://example.com/a", liveStatus: null, liveLocation: null },
        { kind: "url", url: "https://example.com/b", liveStatus: 301, liveLocation: "https://example.com/" },
      ],
    });
    expect(parsed.artifacts).toHaveLength(2);
  });
});
