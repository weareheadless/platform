import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The reuse cache. Its two jobs are to stop a page paying twice for the same answer, and to
 * keep the last answer when the service that owns it stops answering. The second is what
 * turned an outage into an error page; these pin it.
 */

const state = vi.hoisted(() => ({
  rows: new Map<string, { body: string; fetched_at: string }>(),
  db: null as unknown as { prepare: (sql: string) => unknown },
}));

vi.mock("@/lib/db", () => ({
  db: async () => state.db,
  nowIso: () => new Date().toISOString(),
}));

function makeDb() {
  return {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          binds = values;
          return statement;
        },
        async first() {
          if (!sql.includes("SELECT")) return null;
          const row = state.rows.get(String(binds[0]));
          return row ? { ...row } : null;
        },
        async run() {
          if (sql.includes("INSERT")) {
            state.rows.set(String(binds[0]), { body: String(binds[1]), fetched_at: String(binds[2]) });
          }
          if (sql.includes("DELETE")) state.rows.clear();
          return { success: true };
        },
      };
      return statement;
    },
  };
}

const { cached } = await import("@/lib/cache");

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe("the reuse cache", () => {
  beforeEach(() => {
    state.rows.clear();
    state.db = makeDb() as never;
  });

  it("serves a fresh answer without asking the service again", async () => {
    state.rows.set("k", { body: JSON.stringify({ n: 1 }), fetched_at: minutesAgo(0) });
    const load = vi.fn(async () => ({ n: 2 }));
    await expect(cached("k", 60, load)).resolves.toEqual({ n: 1 });
    expect(load).not.toHaveBeenCalled();
  });

  it("serves the last answer when the service fails and the caller allows an old one", async () => {
    state.rows.set("k", { body: JSON.stringify({ n: 1 }), fetched_at: minutesAgo(90) });
    const load = vi.fn(async () => {
      throw new Error("CrawlSEO did not answer");
    });
    await expect(cached("k", 60, load, 6 * 60 * 60)).resolves.toEqual({ n: 1 });
    expect(load).toHaveBeenCalledOnce();
  });

  it("drops the stored answer when the service refuses, so the next reader asks again", async () => {
    state.rows.set("k", { body: JSON.stringify({ n: 1 }), fetched_at: minutesAgo(90) });
    const refused = Object.assign(new Error("CrawlSEO returned 404"), { status: 404 });
    // The reader still gets the last measured answer once; the refusal is not hidden, it is
    // scheduled out of the response.
    await expect(cached("k", 60, async () => Promise.reject(refused), 6 * 60 * 60)).resolves.toEqual({ n: 1 });
    await vi.waitFor(() => expect(state.rows.has("k")).toBe(false));
  });

  it("does not wait for a slow service when a recent answer can be shown", async () => {
    state.rows.set("k", { body: JSON.stringify({ n: 1 }), fetched_at: minutesAgo(5) });
    const started = Date.now();
    const value = await cached(
      "k",
      60,
      // Never answers: the point is that the reader is not held for it.
      () => new Promise<{ n: number }>(() => undefined),
      60 * 60,
    );
    expect(value).toEqual({ n: 1 });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("fails when the answer is older than the caller allows", async () => {
    state.rows.set("k", { body: JSON.stringify({ n: 1 }), fetched_at: minutesAgo(600) });
    const load = vi.fn(async () => {
      throw new Error("CrawlSEO did not answer");
    });
    await expect(cached("k", 60, load, 60 * 60)).rejects.toThrow("CrawlSEO did not answer");
  });

  it("fails when nothing was ever stored", async () => {
    const load = vi.fn(async () => {
      throw new Error("CrawlSEO did not answer");
    });
    await expect(cached("k", 60, load, 6 * 60 * 60)).rejects.toThrow("CrawlSEO did not answer");
  });

  it("stores a new answer so the next reader pays nothing", async () => {
    await cached("k", 60, async () => ({ n: 3 }), 0);
    await expect(cached("k", 60, async () => ({ n: 4 }), 0)).resolves.toEqual({ n: 3 });
  });
});
