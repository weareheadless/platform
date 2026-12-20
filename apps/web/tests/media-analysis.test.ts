import { describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement, D1Result } from "../src/lib/d1";
import { mediaAnalysisPrompt, parseMediaAnalysisResponse, runMediaAnalysisJob, validateAnalysis, type AnalysisDeps, type MediaAnalysisResult } from "../src/lib/media-analysis";
import type { SiteRow } from "../src/lib/sites";

class AnalysisDb implements D1Database {
  row: { status: string; attempts: number; updated_at?: string; model?: string; suggested_name?: string; alt_json?: string; description?: string; error?: string } | null = null;
  prepare(query: string): D1PreparedStatement {
    let values: (string | number | null)[] = [];
    return {
      bind: (...args) => { values = args; return this.prepareBound(query, values); },
      first: async () => null,
      all: async () => ({ results: [], success: true, meta: {} }),
      run: async () => ({ results: [], success: true, meta: {} }),
    } as D1PreparedStatement;
  }
  private prepareBound(query: string, values: (string | number | null)[]): D1PreparedStatement {
    return {
      bind: () => this.prepareBound(query, values),
      first: async <T>() => {
        if (query.startsWith("SELECT status, attempts")) return this.row as T | null;
        return null;
      },
      all: async <T>() => ({ results: [] as T[], success: true, meta: {} }),
      run: async (): Promise<D1Result> => {
        if (query.startsWith("INSERT OR IGNORE") && !this.row) this.row = { status: "pending", attempts: 0 };
        else if (query.startsWith("UPDATE media_analysis SET status = 'pending'")) {
          const staleBefore = typeof values[5] === "string" ? values[5] : "";
          const stale = this.row?.updated_at && this.row.updated_at < staleBefore;
          if (!this.row || this.row.status === "done" || this.row.attempts !== values[3] || this.row.attempts >= Number(values[4]) || !(this.row.status === "failed" || (this.row.status === "pending" && (this.row.attempts === 0 || stale)))) return { results: [], success: true, meta: { changes: 0 } };
          this.row.attempts++;
          this.row.status = "pending";
          this.row.updated_at = String(values[2]);
          this.row.error = undefined;
          return { results: [], success: true, meta: { changes: 1 } };
        } else if (query.startsWith("UPDATE media_analysis SET status = 'done'")) {
          if (this.row) Object.assign(this.row, { status: "done", model: values[2], suggested_name: values[3], alt_json: values[4], description: values[5] });
        } else if (query.startsWith("UPDATE media_analysis SET status = 'failed'")) {
          if (this.row?.status !== "done" && this.row) Object.assign(this.row, { status: "failed", error: values[2] });
        }
        return { results: [], success: true, meta: { changes: 1 } };
      },
    };
  }
  async batch<T>(): Promise<D1Result<T>[]> { return []; }
}

const site = { id: "site-test", status: "ready", url: "https://site.test", provider: "emdash" } as SiteRow;
const result: MediaAnalysisResult = {
  suggestedName: "sunlit-studio", alt: { en: "A sunlit studio interior" },
  description: "Portrait interior with daylight; useful for a studio gallery, but the narrow crop cuts off the table.",
};
function deps(alt: string | null, update = vi.fn(async () => {}), analyze = vi.fn(async () => ({ result, model: "test/vision" }))): AnalysisDeps {
  return {
    media: vi.fn(async () => ({ id: "media-1", storageKey: "key.jpg", filename: "WhatsApp Image.jpeg", alt })),
    image: vi.fn(async () => ({ mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) })),
    analyze, update,
  };
}

describe("media analysis queue job", () => {
  it("accepts usable partial answers with safe fallbacks, but rejects an empty answer", () => {
    expect(validateAnalysis({ alt: { en: "A diver swimming below the surface" } }, "upload.jpeg")).toEqual({
      suggestedName: "upload.jpeg",
      alt: { en: "A diver swimming below the surface" },
      description: "A diver swimming below the surface",
    });
    expect(() => validateAnalysis({ alt: {} }, "upload.jpeg")).toThrow(/empty media analysis: no non-empty alt text/);
    expect(() => parseMediaAnalysisResponse('{"alt":{}}', "upload.jpeg", "length"))
      .toThrow(/no non-empty alt text \(finishReason=length\)/);
  });

  it("limits names and descriptions to visible evidence", () => {
    const prompt = mediaAnalysisPrompt("en");
    expect(prompt).toContain("only what is visibly present");
    expect(prompt).toContain("Do not infer or mention places, people's names, brands, or events unless their text is legible");
    expect(prompt).toContain('"alt":{"en":');
  });

  it("skips completed media", async () => {
    const database = new AnalysisDb();
    database.row = { status: "done", attempts: 1 };
    const calls = deps(null);
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: calls })).resolves.toBe("skipped");
    expect(calls.analyze).not.toHaveBeenCalled();
  });

  it("does not overwrite owner alt text", async () => {
    const database = new AnalysisDb();
    const calls = deps("Owner supplied text");
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: calls })).resolves.toBe("done");
    expect(calls.update).not.toHaveBeenCalled();
    expect(database.row?.alt_json).toBe(JSON.stringify(result.alt));
  });

  it("rechecks EmDash after vision work before writing alt", async () => {
    const database = new AnalysisDb();
    const update = vi.fn(async () => {});
    const calls = deps(null, update);
    let reads = 0;
    calls.media = vi.fn(async () => ({
      id: "media-1", storageKey: "key.jpg", filename: "WhatsApp Image.jpeg",
      alt: ++reads === 1 ? null : "Owner added this during analysis",
    }));
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: calls })).resolves.toBe("done");
    expect(calls.media).toHaveBeenCalledTimes(2);
    expect(update).not.toHaveBeenCalled();
  });

  it("writes primary alt only when empty and keeps the analysis record", async () => {
    const database = new AnalysisDb();
    const update = vi.fn(async () => {});
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: deps(null, update) })).resolves.toBe("done");
    expect(update).toHaveBeenCalledWith("media-1", "A sunlit studio interior");
    expect(database.row?.suggested_name).toBe("sunlit-studio.jpeg");
    expect(database.row?.status).toBe("done");
  });

  it("marks failures retryable and caps attempts at three", async () => {
    const database = new AnalysisDb();
    const failed = deps(null, vi.fn(async () => {}), vi.fn(async () => { throw new Error("vision unavailable"); }));
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: failed })).resolves.toBe("failed");
    expect(database.row).toMatchObject({ status: "failed", attempts: 1, error: "vision unavailable" });
    const retry = deps(null);
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: retry })).resolves.toBe("done");
    expect(database.row?.attempts).toBe(2);
    database.row = { status: "failed", attempts: 3 };
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: deps(null) })).resolves.toBe("capped");
  });

  it("does not let a duplicate delivery claim an in-progress record", async () => {
    const database = new AnalysisDb();
    database.row = { status: "pending", attempts: 1, updated_at: new Date().toISOString() };
    const calls = deps(null);
    await expect(runMediaAnalysisJob(database, site, "media-1", { deps: calls })).resolves.toBe("skipped");
    expect(calls.analyze).not.toHaveBeenCalled();
    expect(database.row?.attempts).toBe(1);
  });
});
