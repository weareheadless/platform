import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

/**
 * Conditional CMS writes: publish, discard, undo and snapshot publish all carry the `_rev` the
 * decision was made from, and a stale token refuses cleanly instead of writing over a newer
 * revision. Verification uses the POST response, never the pre-write read.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  calls: [] as { path: string; method: string; body: unknown; rawBody: string | null }[],
  api: null as null | ((path: string, method: string, body: Record<string, unknown> | null) => Promise<unknown>),
  bucket: new Map<string, string>(),
}));

vi.mock("@/lib/env", () => ({
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
  setting: async () => undefined,
}));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const rawBody = init.body === undefined ? null : String(init.body);
    const body = rawBody === null ? null : (JSON.parse(rawBody) as Record<string, unknown>);
    state.calls.push({ path, method, body, rawBody });
    if (!state.api) throw new Error(`unexpected siteApi ${method} ${path}`);
    return state.api(path, method, body);
  },
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      SITE_SNAPSHOTS: {
        put: async (key: string, value: string) => {
          state.bucket.set(key, value);
        },
        get: async (key: string) => (state.bucket.has(key) ? { text: async () => state.bucket.get(key)! } : null),
        delete: async (key: string) => {
          state.bucket.delete(key);
        },
      },
    },
    ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) },
  }),
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
const {
  PublishConflictError,
  PublishVerificationError,
  discardDraft,
  publishEntry,
  undoPublish,
} = await import("@/lib/site-publish");
const { createPending, readPending, applyPending } = await import("@/lib/site-pending");
const { restoreSnapshot } = await import("@/lib/snapshots");

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  url: "https://site.test",
  status: "ready",
  provider: "emdash",
} as never;

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash')")
    .run();
  state.database = database;
  state.sqlite = sqlite;
  state.calls = [];
  state.api = null;
  state.bucket = new Map();
  return { database, sqlite };
}

const publishEventCount = () =>
  (state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_publishes WHERE site_id = 'site-a'").get() as { n: number }).n;

beforeEach(() => {
  world();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("conditional publish", () => {
  it("sends the revision token and records the publish only when the live revision matches the approved draft", async () => {
    const { database, sqlite } = world();
    state.api = async (path, method, body) => {
      expect(path).toBe("/_emdash/api/content/pages/pg_home/publish");
      expect(method).toBe("POST");
      expect(body).toEqual({ _rev: "rev-draft-1" });
      return {
        item: { id: "pg_home", status: "published", liveRevisionId: "draft-1", draftRevisionId: null },
        _rev: "rev-after",
      };
    };

    const result = await publishEntry(database, site, "pages", "pg_home", "Home", "owner", {
      rev: "rev-draft-1",
      liveRevision: "live-1",
      draftRevision: "draft-1",
    });

    expect(result).toMatchObject({ id: "pg_home", liveRevision: "draft-1", rev: "rev-after" });
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]!.rawBody).toBe(JSON.stringify({ _rev: "rev-draft-1" }));
    expect(sqlite.prepare("SELECT action, live_before, live_after FROM site_publishes").all()).toEqual([
      { action: "publish", live_before: "live-1", live_after: "draft-1" },
    ]);
  });

  it("refuses a stale revision with a clean conflict and writes no publish record", async () => {
    const { database } = world();
    state.api = async () => {
      throw new SiteApiError(
        'POST /_emdash/api/content/pages/pg_home/publish → 409: {"error":{"code":"CONFLICT","message":"Content has been modified since last read (version conflict)"}}',
        409,
      );
    };

    let caught: unknown;
    try {
      await publishEntry(database, site, "pages", "pg_home", "Home", "owner", {
        rev: "rev-stale",
        liveRevision: "live-1",
        draftRevision: "draft-1",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PublishConflictError);
    expect((caught as Error).message).toContain("The site changed since this was prepared");
    expect(state.calls[0]!.body).toEqual({ _rev: "rev-stale" });
    expect(publishEventCount()).toBe(0);
  });

  it("rejects malformed collection or entry path segments before any request", async () => {
    const { database } = world();
    state.api = async () => {
      throw new Error("no request should be sent");
    };
    await expect(
      publishEntry(database, site, "", "pg_home", "Home", "owner", {
        rev: "rev",
        liveRevision: null,
        draftRevision: "draft-1",
      }),
    ).rejects.toThrow(/collection/);
    await expect(
      publishEntry(database, site, "pages", "pg/../home", "Home", "owner", {
        rev: "rev",
        liveRevision: null,
        draftRevision: "draft-1",
      }),
    ).rejects.toThrow(/entry id/);
    expect(state.calls).toEqual([]);
  });

  it("fails closed without a revision token and sends no publish request", async () => {
    const { database } = world();
    state.api = async () => {
      throw new Error("no request should be sent");
    };
    await expect(
      publishEntry(database, site, "pages", "pg_home", "Home", "owner", {
        rev: "",
        liveRevision: "live-1",
        draftRevision: "draft-1",
      }),
    ).rejects.toThrow(/revision token/i);
    expect(state.calls).toEqual([]);
    expect(publishEventCount()).toBe(0);
  });

  it("rejects an unconfirmed or unexpected live revision and records nothing", async () => {
    const { database } = world();
    state.api = async () => ({
      item: { id: "pg_home", status: "published", liveRevisionId: "other-draft", draftRevisionId: null },
      _rev: "rev-after",
    });
    await expect(
      publishEntry(database, site, "pages", "pg_home", "Home", "owner", {
        rev: "rev-draft-1",
        liveRevision: "live-1",
        draftRevision: "draft-1",
      }),
    ).rejects.toBeInstanceOf(PublishVerificationError);
    expect(publishEventCount()).toBe(0);

    state.api = async () => ({});
    await expect(
      publishEntry(database, site, "pages", "pg_home", "Home", "owner", {
        rev: "rev-draft-1",
        liveRevision: "live-1",
        draftRevision: "draft-1",
      }),
    ).rejects.toBeInstanceOf(PublishVerificationError);
    expect(publishEventCount()).toBe(0);
  });

  it("publishes an approved draft through the default gateway with the fresh view's _rev and marks it applied", async () => {
    const { database, sqlite } = world();
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    state.api = async (path, method, body) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        return {
          item: {
            id: "pg_home",
            status: "published",
            data: { title: "New" },
            liveData: { title: "Old" },
            liveRevisionId: "live-1",
            draftRevisionId: "draft-1",
          },
          _rev: "rev-view-1",
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/publish") {
        expect(body).toEqual({ _rev: "rev-view-1" });
        return {
          item: { id: "pg_home", status: "published", liveRevisionId: "draft-1", draftRevisionId: null },
          _rev: "rev-after",
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };

    await applyPending(database, site, pending.id, "owner");
    expect((await readPending(database, pending.id))?.status).toBe("applied");
    const publishCalls = state.calls.filter((call) => call.path.endsWith("/publish"));
    expect(publishCalls).toHaveLength(1);
    expect(publishCalls[0]!.rawBody).toBe(JSON.stringify({ _rev: "rev-view-1" }));
    expect(sqlite.prepare("SELECT action, live_after FROM site_publishes").all()).toEqual([
      { action: "publish", live_after: "draft-1" },
    ]);
  });

  it("refuses a stale conditional publish cleanly, keeps the pending change stale and records nothing", async () => {
    const { database } = world();
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    state.api = async (path, method) => {
      if (method === "GET") {
        return {
          item: {
            id: "pg_home",
            status: "published",
            data: { title: "New" },
            liveData: { title: "Old" },
            liveRevisionId: "live-1",
            draftRevisionId: "draft-1",
          },
          _rev: "rev-view-1",
        };
      }
      if (method === "POST" && path.endsWith("/publish")) {
        throw new SiteApiError('POST /_emdash/api/content/pages/pg_home/publish → 409: {"error":{"code":"CONFLICT"}}', 409);
      }
      throw new Error(`unexpected ${method} ${path}`);
    };

    let caught: unknown;
    try {
      await applyPending(database, site, pending.id, "owner");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "PendingApplyError", uncertainWrites: false });
    expect((caught as Error).message).toContain("The site changed since this was prepared");
    expect((await readPending(database, pending.id))?.status).toBe("stale");
    expect(publishEventCount()).toBe(0);
    const publishCalls = state.calls.filter((call) => call.path.endsWith("/publish"));
    expect(publishCalls).toHaveLength(1);
    expect(publishCalls[0]!.rawBody).toBe(JSON.stringify({ _rev: "rev-view-1" }));
  });

  it("fails closed when the hosted view returns no _rev for an approvable draft", async () => {
    const { database } = world();
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    state.api = async (_path, method) => {
      if (method === "GET") {
        return {
          item: {
            id: "pg_home",
            status: "published",
            data: { title: "New" },
            liveData: { title: "Old" },
            liveRevisionId: "live-1",
            draftRevisionId: "draft-1",
          },
        };
      }
      throw new Error("no publish request should be sent");
    };

    let caught: unknown;
    try {
      await applyPending(database, site, pending.id, "owner");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "PendingApplyError", uncertainWrites: false });
    expect((caught as Error).message).toMatch(/revision token|changed since|cannot be checked/i);
    expect((await readPending(database, pending.id))?.status).toBe("pending");
    expect(state.calls.some((call) => call.method === "POST")).toBe(false);
    expect(publishEventCount()).toBe(0);
  });
});

describe("conditional discard", () => {
  it("sends the viewed _rev and refuses a stale discard without recording it", async () => {
    const { database } = world();
    const server = { draftRevisionId: "draft-2", rev: "rev-2", discards: 0 };
    state.api = async (path, method, body) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        /* The newer draft lands between the read and the conditional discard. */
        const answer = {
          item: {
            id: "pg_home",
            status: "published",
            data: { title: "Newer draft" },
            liveData: { title: "Old" },
            liveRevisionId: "live-1",
            draftRevisionId: server.draftRevisionId,
          },
          _rev: server.rev,
        };
        server.draftRevisionId = "draft-newer";
        server.rev = "rev-newer";
        return answer;
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/discard-draft") {
        expect(body).toEqual({ _rev: "rev-2" });
        if (body?._rev !== server.rev) {
          throw new SiteApiError('POST /_emdash/api/content/pages/pg_home/discard-draft → 409: {"error":{"code":"CONFLICT"}}', 409);
        }
        server.discards += 1;
        return { item: { id: "pg_home", liveRevisionId: "live-1", draftRevisionId: null }, _rev: "rev-after" };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };

    let caught: unknown;
    try {
      await discardDraft(database, site, "pages", "pg_home", "Home", "owner");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PublishConflictError);
    expect((caught as Error).message).toContain("newer draft was kept");
    expect(server.draftRevisionId).toBe("draft-newer");
    expect(server.discards).toBe(0);
    expect(publishEventCount()).toBe(0);
    expect(state.calls.find((call) => call.method === "POST")?.rawBody).toBe(JSON.stringify({ _rev: "rev-2" }));
  });
});

describe("conditional undo", () => {
  function seedPublish(sqlite: Database.Database, liveBefore: string | null, liveAfter: string | null) {
    sqlite
      .prepare(
        "INSERT INTO site_publishes (id, site_id, collection, entry_id, title, action, live_before, live_after, author, created_at) VALUES ('pub-1', 'site-a', 'pages', 'pg_home', 'Home', 'publish', ?, ?, 'owner', '2026-12-14T00:00:00Z')",
      )
      .run(liveBefore, liveAfter);
  }

  it("refuses undo before restoring or unpublishing when live moved past the recorded publish", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    state.api = async (path, method) => {
      expect(method).toBe("GET");
      expect(path).toBe("/_emdash/api/content/pages/pg_home");
      return {
        item: {
          id: "pg_home",
          status: "published",
          data: { title: "Newer" },
          liveData: { title: "Newer" },
          liveRevisionId: "live-rev-newer",
          draftRevisionId: "draft-other",
        },
        _rev: "rev-current",
      };
    };

    let caught: unknown;
    try {
      await undoPublish(database, site, "pub-1", "owner");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PublishConflictError);
    expect(state.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /_emdash/api/content/pages/pg_home",
    ]);
    const actions = sqlite.prepare("SELECT action FROM site_publishes ORDER BY rowid").all() as { action: string }[];
    expect(actions).toEqual([{ action: "publish" }]);
  });

  it("re-checks live after restore and publishes the restored draft with the fresh _rev", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    let restored = false;
    state.api = async (path, method, body) => {
      if (method === "POST" && path === "/_emdash/api/revisions/live-rev-old/restore") {
        expect(body).toEqual({});
        restored = true;
        return { item: { id: "pg_home", liveRevisionId: "live-rev-after", draftRevisionId: "draft-restored" }, _rev: "rev-restored" };
      }
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        return restored
          ? {
              item: {
                id: "pg_home",
                status: "published",
                data: { title: "Old" },
                liveData: { title: "New" },
                liveRevisionId: "live-rev-after",
                draftRevisionId: "draft-restored",
              },
              _rev: "rev-after-restore",
            }
          : {
              item: {
                id: "pg_home",
                status: "published",
                data: { title: "New" },
                liveData: { title: "New" },
                liveRevisionId: "live-rev-after",
                draftRevisionId: "draft-candidate",
              },
              _rev: "rev-before-restore",
            };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/publish") {
        expect(body).toEqual({ _rev: "rev-after-restore" });
        return { item: { id: "pg_home", status: "published", liveRevisionId: "draft-restored", draftRevisionId: null }, _rev: "rev-published" };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };

    await undoPublish(database, site, "pub-1", "owner");
    const publishCall = state.calls.find((call) => call.path.endsWith("/publish"));
    expect(publishCall?.rawBody).toBe(JSON.stringify({ _rev: "rev-after-restore" }));
    const rows = sqlite.prepare("SELECT action, live_before, live_after, reverses FROM site_publishes ORDER BY rowid").all() as {
      action: string;
      live_before: string | null;
      live_after: string | null;
      reverses: string | null;
    }[];
    expect(rows[1]).toEqual({ action: "undo", live_before: null, live_after: "draft-restored", reverses: "pub-1" });
  });

  it("sends the current _rev when undo takes a never-published entry offline", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, null, "live-rev-after");
    state.api = async (path, method, body) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        return {
          item: {
            id: "pg_home",
            status: "published",
            data: { title: "New" },
            liveData: { title: "New" },
            liveRevisionId: "live-rev-after",
            draftRevisionId: "draft-new",
          },
          _rev: "rev-now",
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/unpublish") {
        expect(body).toEqual({ _rev: "rev-now" });
        return { item: { id: "pg_home", status: "draft", liveRevisionId: null, draftRevisionId: "draft-new" }, _rev: "rev-after" };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };

    await undoPublish(database, site, "pub-1", "owner");
    expect(state.calls.find((call) => call.path.endsWith("/unpublish"))?.rawBody).toBe(JSON.stringify({ _rev: "rev-now" }));
  });
});

describe("conditional snapshot restore", () => {
  it("captures the PUT response _rev and sends it to the follow-up publish", async () => {
    const { database, sqlite } = world();
    const snapshotFile = {
      version: 1,
      siteId: "site-a",
      takenAt: "2026-01-01T00:00:00.000Z",
      entries: [
        {
          collection: "pages",
          id: "pg_home",
          slug: "home",
          publishedAt: "2026-01-01T00:00:00.000Z",
          status: "published",
          data: { title: "Restored" },
        },
      ],
      menus: [],
      settings: { title: "Fixture Site", tagline: "A fixture" },
    };
    const objectKey = "site-a/2026-01-01T00-00-00-000Z.json";
    state.bucket.set(objectKey, JSON.stringify(snapshotFile));
    sqlite
      .prepare(
        "INSERT INTO site_snapshots (id, site_id, object_key, reason, hash, size, author, created_at) VALUES ('snap-1', 'site-a', ?, 'saved', 'h', 1, 'owner', '2026-01-01T00:00:00.000Z')",
      )
      .run(objectKey);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "site.test" && url.pathname === "/_emdash/api/mcp") {
        const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string } };
        const answer = call.params?.name === "menu_list" ? [] : { title: "Fixture Site", tagline: "A fixture" };
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    state.api = async (path, method, body) => {
      if (method === "GET" && path.startsWith("/_emdash/api/content/pages?limit=100")) {
        return { items: [{ id: "pg_home" }], nextCursor: undefined };
      }
      if (method === "GET" && (path.startsWith("/_emdash/api/content/theme?limit=100") || path.startsWith("/_emdash/api/content/code?limit=100"))) {
        return { items: [], nextCursor: undefined };
      }
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        return {
          item: {
            id: "pg_home",
            slug: "home",
            status: "published",
            published_at: "2026-01-01T00:00:00.000Z",
            data: { title: "Current" },
            liveRevisionId: "live-current",
            draftRevisionId: null,
          },
          _rev: "rev-live",
        };
      }
      if (method === "PUT" && path === "/_emdash/api/content/pages/pg_home") {
        expect(body).toEqual({ data: { title: "Restored" }, _rev: "rev-live" });
        return {
          item: { id: "pg_home", slug: "home", status: "published", data: { title: "Restored" }, liveRevisionId: "live-current", draftRevisionId: "draft-restored" },
          _rev: "rev-put",
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/publish") {
        expect(body).toEqual({ _rev: "rev-put" });
        return {
          item: { id: "pg_home", slug: "home", status: "published", liveRevisionId: "draft-restored", draftRevisionId: null },
          _rev: "rev-published",
        };
      }
      throw new Error(`unexpected siteApi ${method} ${path}`);
    };

    const skipped = await restoreSnapshot(database, site, "snap-1", "owner");
    expect(skipped).toEqual([]);
    const put = state.calls.find((call) => call.method === "PUT");
    const publish = state.calls.find((call) => call.path.endsWith("/publish"));
    expect(put?.body).toEqual({ data: { title: "Restored" }, _rev: "rev-live" });
    expect(publish?.rawBody).toBe(JSON.stringify({ _rev: "rev-put" }));
  });
});

describe("direct webmaster publish", () => {
  it("goLive reads the fresh view's _rev and expects the approved draft revision", async () => {
    const { database, sqlite } = world();
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('asked', 'site-a', 'user', 'Update the page.', 'owner', '2026-12-14T00:00:00Z')")
      .run();
    const { finishTurn } = await import("@/lib/webmaster");
    const { readSiteById } = await import("@/lib/sites");
    const siteRow = (await readSiteById(database, "site-a"))!;
    state.api = async (path, method, body) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/home") {
        return {
          item: {
            id: "home",
            slug: "home",
            status: "published",
            data: { title: "New" },
            liveData: { title: "Old" },
            liveRevisionId: "live-1",
            draftRevisionId: "draft-1",
          },
          _rev: "rev-live",
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/home/publish") {
        expect(body).toEqual({ _rev: "rev-live" });
        return {
          item: { id: "home", status: "published", liveRevisionId: "draft-1", draftRevisionId: null },
          _rev: "rev-after",
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const turn = {
      database,
      site: siteRow,
      token: "",
      complete: null,
      runPhoto: null,
      deadline: Date.now() + 60_000,
      usedPhotos: new Set<string>(),
      touched: new Map([["pages:home", { collection: "pages", id: "home" }]]),
      live: new Set<string>(),
      connector: { provider: "emdash" },
      proposals: new Set<string>(),
      writes: new Set<string>(),
      holds: [],
    } as never;

    await finishTurn(database, siteRow, {} as never, turn, "Updated the page.", "owner", Promise.resolve(null), "asked", false);

    expect(state.calls.find((call) => call.path.endsWith("/publish"))?.rawBody).toBe(JSON.stringify({ _rev: "rev-live" }));
    expect(sqlite.prepare("SELECT action, live_after FROM site_publishes").all()).toEqual([
      { action: "publish", live_after: "draft-1" },
    ]);
  });
});
