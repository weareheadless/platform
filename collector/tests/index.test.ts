import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunDraft } from "@platform/contracts/ingest";
import type { ContentItemDraft } from "@platform/contracts/content";

import { post, postGroups, postItems } from "../src/index";

function run(sourceRef: string, status: RunDraft["status"] = "succeeded"): RunDraft {
  return {
    sourceRef,
    lane: "website",
    customerKey: { system: "crawlseo_project", value: "p1" },
    stage: "crawl",
    status,
    trigger: "schedule",
  };
}

function okResponse(): Response {
  return new Response(JSON.stringify({ upserted: 1, unmapped: 0 }), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("collector ingest posting", () => {
  it("chunks runs above 500 into batches of 300", async () => {
    const bodies: { source: string; runs: RunDraft[] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as { source: string; runs: RunDraft[] });
        return okResponse();
      }),
    );

    const runs = Array.from({ length: 502 }, (_, index) => run(`job-${index}`));
    await post("http://worker.test/api/ingest/runs", "token", "crawlseo:jobs", runs);

    expect(bodies.map((body) => body.runs.length)).toEqual([300, 202]);
    expect(bodies.every((body) => body.source === "crawlseo:jobs")).toBe(true);
    expect(bodies.flatMap((body) => body.runs.map((item) => item.sourceRef))).toEqual(runs.map((item) => item.sourceRef));
  });

  it("keeps posting later batches and sources after a failed post, preserving failed status", async () => {
    const seen: { source: string; statuses: string[] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { source: string; runs: RunDraft[] };
        seen.push({ source: body.source, statuses: body.runs.map((item) => String(item.status)) });
        if (body.source === "crawlseo:jobs") {
          return new Response(JSON.stringify({ error: "Invalid ingest body" }), { status: 400 });
        }
        return okResponse();
      }),
    );

    await postGroups("http://worker.test/api/ingest/runs", "token", [
      { source: "crawlseo:jobs", runs: Array.from({ length: 502 }, (_, index) => run(`job-${index}`)) },
      {
        source: "reaiupdate:weekly-article",
        runs: [run("report-1", "failed")],
      },
      { source: "journal:social-cycle", runs: [run("cycle-1")] },
    ]);

    // Both crawlseo batches were attempted despite the failure.
    expect(seen.filter((entry) => entry.source === "crawlseo:jobs")).toHaveLength(2);
    expect(seen.find((entry) => entry.source === "reaiupdate:weekly-article")?.statuses).toEqual(["failed"]);
    expect(seen.find((entry) => entry.source === "journal:social-cycle")?.statuses).toEqual(["succeeded"]);
  });

  it("isolates item batch failures and still posts later batches", async () => {
    const lengths: number[] = [];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { items: ContentItemDraft[] };
        lengths.push(body.items.length);
        call += 1;
        return call === 1 ? new Response("temporary failure", { status: 500 }) : okResponse();
      }),
    );

    const items = Array.from({ length: 350 }, (_, index) => ({ sourceRef: `item-${index}` }) as ContentItemDraft);
    await expect(postItems("http://worker.test/api/ingest/runs", "token", "cicero:item", items)).rejects.toThrow();
    expect(lengths).toEqual([300, 50]);
  });
});
