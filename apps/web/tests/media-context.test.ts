import { describe, expect, it, vi } from "vitest";
import { buildMediaContext, MEDIA_CONTEXT_LIMIT, parseSiteMedia, type MediaAnalysis } from "../src/lib/media-context";

describe("site media context", () => {
  it("shows a bounded live list and enqueues items that have not been analysed", async () => {
    const ids = Array.from({ length: MEDIA_CONTEXT_LIMIT + 4 }, (_, i) => `m${i}`);
    const enqueue = vi.fn(async () => {});
    const readAnalysis = vi.fn(async (selected: string[]) => new Map<string, MediaAnalysis>([
      ["m0", { status: "done", attempts: 1, suggested_name: "warm-studio.jpg", alt_json: '{"en":"A studio"}', description: "Portrait orientation; suitable for a gallery." }],
    ]));
    const now = new Date();
    const context = await buildMediaContext({
      list: async () => ({ files: ids.map((id, i) => ({
        id, filename: `${id}.jpg`, storageKey: `uploads/${id}.jpg`, mimeType: "image/jpeg",
        width: 400, height: 600, alt: null, uploadedAt: new Date(now.getTime() - i * 60_000).toISOString(),
      })) }),
      readAnalysis, enqueue, now,
    });
    expect(context).toContain("newest 20 of 24; list bounded at 20");
    expect(context).toContain("m0; storageKey=uploads/m0.jpg; file=m0.jpg; image/jpeg; 400x600; uploaded=");
    expect(context).toContain("uploaded in the last hour; suggested=warm-studio.jpg");
    expect(context).toContain("not analysed yet");
    expect(context).not.toContain("- m20;");
    expect(readAnalysis).toHaveBeenCalledWith(ids.slice(0, MEDIA_CONTEXT_LIMIT));
    expect(enqueue).toHaveBeenCalledTimes(MEDIA_CONTEXT_LIMIT - 1);
  });

  it("reports an unavailable live list rather than silently omitting it", async () => {
    await expect(buildMediaContext({
      list: async () => { throw new Error("site MCP timed out"); },
      readAnalysis: async () => new Map(), enqueue: async () => {},
    })).resolves.toBe("--- Site media library ---\nmedia list unavailable: site MCP timed out");
  });

  it("reports unavailable analysis storage and does not falsely mark items as unanalyzed", async () => {
    const enqueue = vi.fn(async () => {});
    await expect(buildMediaContext({
      list: async () => [{ id: "m1" }],
      readAnalysis: async () => { throw new Error("D1 read failed"); },
      enqueue,
    })).resolves.toContain("analysis record unavailable");
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("accepts common media_list response shapes and ignores malformed rows", () => {
    expect(parseSiteMedia({ items: [{ id: "ok", meta: { storageKey: "a.jpg" } }, { filename: "no-id" }] }))
      .toEqual([{ id: "ok", storageKey: "a.jpg", filename: undefined, mimeType: undefined, width: undefined, height: undefined, alt: null, description: null, uploadedAt: null }]);
  });
});
