import { beforeEach, describe, expect, it, vi } from "vitest";

import { inventoryAnswer, mediaLibraryUnavailableAnswer, runMediaLookup } from "../src/lib/media-lookup";
import { asksForMediaLookup } from "../src/lib/record-step";
import type { MediaAnalysis, MediaContextDeps, MediaInventory, SiteMedia } from "../src/lib/media-context";

/**
 * A standalone media question is answered from the live library record, not from a workspace and
 * not from the images themselves: these tests pin the grounding (no invented item, date or match),
 * the bound on what is read, and the deterministic fallback when the optional wording pass fails.
 */

type LlmBody = { messages?: { role?: string; content?: unknown }[]; tools?: unknown; max_tokens?: number };

const state = vi.hoisted(() => ({
  complete: null as null | ((body: LlmBody) => Promise<unknown>),
  calls: [] as LlmBody[],
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => async (body: LlmBody) => {
    state.calls.push(body);
    if (!state.complete) throw new Error("no model configured in this test");
    return state.complete(body);
  },
}));

const NOW = new Date("2026-12-20T12:00:00Z");

function item(id: string, uploadedAt: string, extra: Partial<SiteMedia> = {}): SiteMedia {
  return { id, uploadedAt, ...extra };
}

function analysis(status: MediaAnalysis["status"], description: string | null = null): MediaAnalysis {
  return { status, attempts: 1, suggested_name: null, alt_json: null, description };
}

function inventory(overrides: Partial<MediaInventory> = {}): MediaInventory {
  const newest = overrides.newest ?? [];
  return {
    listed: overrides.listed ?? newest,
    newest,
    analysis: overrides.analysis ?? new Map(),
    analysisUnavailable: overrides.analysisUnavailable ?? false,
    now: overrides.now ?? NOW,
  };
}

function deps(source: MediaInventory): MediaContextDeps {
  return {
    list: async () => ({ files: source.listed }),
    readAnalysis: async () => source.analysis,
    enqueue: async () => {},
    now: source.now,
  };
}

beforeEach(() => {
  state.complete = null;
  state.calls = [];
  vi.useRealTimers();
});

describe("the grounded media answer", () => {
  it("names the upload date and stored description of an item uploaded today", () => {
    const photo = item("m1", "2026-12-20T09:14:00Z");
    const answer = inventoryAnswer(
      inventory({ newest: [photo], analysis: new Map([["m1", analysis("done", "A couple on a beach at sunset")]]) }),
      "Can you check for photos I uploaded today?",
    );

    expect(answer).toContain("I read all 1 item in your site's media library.");
    expect(answer).toContain("1 of the newest 1 was uploaded on 2026-12-20 (UTC).");
    expect(answer).toContain("2026-12-20 09:14 UTC: A couple on a beach at sunset");
    expect(answer).toContain("I answered from the library record");
    // No file name, id or storage key leaks into a chat answer.
    expect(answer).not.toContain("m1");
    expect(answer).not.toContain(".jpg");
  });

  it("says plainly when the newest items were not uploaded today instead of implying a match", () => {
    const photo = item("m1", "2026-12-18T10:00:00Z");
    const answer = inventoryAnswer(
      inventory({ newest: [photo], analysis: new Map([["m1", analysis("done", "A red bicycle against a wall")]]) }),
      "Any photos of a red car uploaded today?",
    );

    expect(answer).toContain("None of the newest 1 was uploaded on 2026-12-20 (UTC).");
    // The record says nothing about a red car, so the answer never pretends it does.
    expect(answer).not.toContain("red car");
    expect(answer).toContain("A red bicycle against a wall");
  });

  it("bounds what it reads and says which items have not been analysed yet", () => {
    const newest = Array.from({ length: 20 }, (_, i) =>
      item(`m${i}`, new Date(Date.parse("2026-12-19T10:00:00Z") + i * 60_000).toISOString()));
    const listed = [
      ...newest,
      ...Array.from({ length: 5 }, (_, i) => item(`x${i}`, "2026-12-01T10:00:00Z")),
    ];
    const answer = inventoryAnswer(
      inventory({ newest, listed, analysis: new Map([["m0", analysis("pending")]]) }),
      "What photos are in the library?",
    );

    expect(answer).toContain("I read the newest 20 of 25 items in your site's media library.");
    expect(answer).toContain("2026-12-19 10:00 UTC: analysis is still running");
    expect(answer).toContain("...and 12 more among the newest 20.");
    expect(answer).toContain("not analysed yet");
    expect(answer).toContain("can only say when they were uploaded, not what they show");
  });

  it("says the library is empty rather than inventing something in it", () => {
    const answer = inventoryAnswer(inventory(), "What did I upload this week?");
    expect(answer).toContain("media library is empty");
    expect(answer).toContain("Nothing on your site has changed.");
  });
});

describe("the read-only media guard", () => {
  it.each([
    "Can you check for photoshoot pictures that I uploaded today?",
    "Show me the photos I uploaded today",
    "What photos did I upload today?",
    "What images are in my media library?",
  ])("treats %s as a lookup", (text) => {
    expect(asksForMediaLookup(text)).toBe(true);
  });

  it.each([
    "Add these photos to the homepage",
    "Replace the hero image with the new one",
    "Can you check the photos and add the best one to the homepage?",
    "Can you upload the photos from today?",
    "What images are on the homepage?",
    "What media coverage do we have today?",
    "What services do we offer?",
  ])("does not treat %s as a lookup", (text) => {
    expect(asksForMediaLookup(text)).toBe(false);
  });
});

describe("runMediaLookup", () => {
  it("reports a library it cannot read instead of guessing", async () => {
    const result = await runMediaLookup({
      list: async () => { throw new Error("media_list failed"); },
      readAnalysis: async () => new Map(),
      enqueue: async () => {},
    }, "check today's photos");

    expect(result).toEqual({ answer: mediaLibraryUnavailableAnswer(), listed: 0, read: 0, failed: true });
  });

  it("keeps the inventory answer when no wording model is configured", async () => {
    const photo = item("m1", "2026-12-20T09:14:00Z");
    const source = inventory({ newest: [photo], analysis: new Map([["m1", analysis("done", "A couple on a beach")]]) });
    const question = "What did I upload today?";

    const result = await runMediaLookup(deps(source), question);

    expect(result.failed).toBe(false);
    expect(result.listed).toBe(1);
    expect(result.read).toBe(1);
    expect(result.answer).toBe(inventoryAnswer(source, question));
  });

  it("uses one bounded, tool-free wording pass over the same evidence and records its usage", async () => {
    const photo = item("m1", "2026-12-20T09:14:00Z");
    const source = inventory({ newest: [photo], analysis: new Map([["m1", analysis("done", "A couple on a beach")]]) });
    state.complete = async () => ({
      message: { content: "  You uploaded one photo today: a couple on a beach.  " },
      usage: { prompt_tokens: 10, completion_tokens: 12, cost: 0.0001 },
      provider: "fixture",
      model: "fixture",
    });
    const recordUsage = vi.fn(async () => {});

    const result = await runMediaLookup(deps(source), "What did I upload today?", { recordUsage });

    expect(result.answer).toBe("You uploaded one photo today: a couple on a beach.");
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ provider: "fixture", model: "fixture" }));
    const body = state.calls[0]!;
    expect(body.tools).toBeUndefined();
    expect(body.max_tokens).toBe(300);
    expect(String(body.messages?.[0]?.content)).toContain("Never invent");
    expect(String(body.messages?.[1]?.content)).toContain("A couple on a beach");
    // The evidence carries dates and descriptions, never file names or storage keys.
    expect(String(body.messages?.[1]?.content)).not.toContain("m1");
  });

  it("keeps the inventory answer when the wording pass returns nothing", async () => {
    const photo = item("m1", "2026-12-20T09:14:00Z");
    const source = inventory({ newest: [photo] });
    state.complete = async () => ({ message: { content: "   " }, usage: null, provider: "fixture", model: "fixture" });

    const result = await runMediaLookup(deps(source), "What did I upload today?");

    expect(result.answer).toBe(inventoryAnswer(source, "What did I upload today?"));
  });

  it("stops waiting for wording at its bound and keeps the inventory", async () => {
    vi.useFakeTimers();
    const photo = item("m1", "2026-12-20T09:14:00Z");
    const source = inventory({ newest: [photo] });
    state.complete = () => new Promise(() => {});

    const pending = runMediaLookup(deps(source), "What did I upload today?");
    await vi.advanceTimersByTimeAsync(12_001);
    const result = await pending;

    expect(result.answer).toBe(inventoryAnswer(source, "What did I upload today?"));
  });
});
