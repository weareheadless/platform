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
  deleteDraft,
  discardDraft,
  publishEntry,
  undoPublish,
} = await import("@/lib/site-publish");
const { createPending, readPending, applyPending, withdrawPending } = await import("@/lib/site-pending");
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

  it("publishes a newly created draft without a staged revision as its starting revision", async () => {
    const { database, sqlite } = world();
    state.api = async (path, method, body) => {
      expect(path).toBe("/_emdash/api/content/pages/new-page/publish");
      expect(method).toBe("POST");
      expect(body).toEqual({ _rev: "rev-new" });
      return {
        item: { id: "new-page", status: "published", liveRevisionId: "starting-rev", draftRevisionId: null },
        _rev: "rev-after",
      };
    };
    const pending = await createPending(
      database,
      site,
      "Publish the new page.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "new-page", title: "New page" },
          swaps: [],
          expect: { live_revision: null, draft_revision: null },
        },
      ],
      "webmaster",
    );
    // The default gateway reads the draft view, then publishes it.
    const read = state.api;
    state.api = async (path, method, body) => {
      if (method === "GET" && path.endsWith("/_emdash/api/content/pages/new-page")) {
        return {
          item: { id: "new-page", slug: "new-page", status: "draft", data: { title: "New page" }, liveRevisionId: null, draftRevisionId: null },
          _rev: "rev-new",
        };
      }
      return read!(path, method, body);
    };
    const applied = await applyPending(database, site, pending.id, "owner");
    expect(applied).toEqual({ writes: [] });
    expect(sqlite.prepare("SELECT action, live_before, live_after FROM site_publishes").all()).toEqual([
      { action: "publish", live_before: null, live_after: "starting-rev" },
    ]);
    expect((await readPending(database, pending.id))?.status).toBe("applied");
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

describe("deleting a created draft that was never published", () => {
  it("deletes the item through the content API when its held change is discarded, and records a discard", async () => {
    const { database, sqlite } = world();
    state.api = async (path, method) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/new-page") {
        return {
          item: {
            id: "new-page",
            status: "draft",
            data: { title: "New page" },
            liveRevisionId: null,
            draftRevisionId: null,
          },
          _rev: "rev-new",
        };
      }
      if (method === "DELETE" && path === "/_emdash/api/content/pages/new-page") {
        return { deleted: true, id: "new-page" };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const pending = await createPending(
      database,
      site,
      "A new page.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "new-page", title: "New page" },
          swaps: [],
          expect: { live_revision: null, draft_revision: null },
        },
      ],
      "webmaster",
    );

    await withdrawPending(database, site, pending.id);

    expect(state.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /_emdash/api/content/pages/new-page",
      "DELETE /_emdash/api/content/pages/new-page",
    ]);
    expect((await readPending(database, pending.id))?.status).toBe("withdrawn");
    expect(sqlite.prepare("SELECT action, entry_id, live_before, live_after FROM site_publishes").all()).toEqual([
      { action: "discard", entry_id: "new-page", live_before: null, live_after: null },
    ]);
  });

  it("clears a published item's pending revision instead of deleting the item", async () => {
    const { database } = world();
    state.api = async (path, method, body) => {
      if (method === "GET" && path === "/_emdash/api/content/pages/home") {
        return {
          item: {
            id: "home",
            status: "published",
            data: { title: "Home, newer" },
            liveData: { title: "Home" },
            liveRevisionId: "live-1",
            draftRevisionId: "draft-2",
          },
          _rev: "rev-home",
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/home/discard-draft") {
        expect(body).toEqual({ _rev: "rev-home" });
        return { item: { id: "home", status: "published", liveRevisionId: "live-1", draftRevisionId: null }, _rev: "rev-after" };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const pending = await createPending(
      database,
      site,
      "A change to the home page.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-2" },
        },
      ],
      "webmaster",
    );

    await withdrawPending(database, site, pending.id);

    expect(state.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /_emdash/api/content/pages/home",
      "POST /_emdash/api/content/pages/home/discard-draft",
    ]);
    expect((await readPending(database, pending.id))?.status).toBe("withdrawn");
  });

  it("rejects malformed collection or entry path segments before any delete request", async () => {
    const { database } = world();
    state.api = async () => {
      throw new Error("no request should be sent");
    };
    await expect(deleteDraft(database, site, "", "new-page", "New page", "owner")).rejects.toThrow(/collection/);
    await expect(deleteDraft(database, site, "pages", "new/../page", "New page", "owner")).rejects.toThrow(/entry id/);
    expect(state.calls).toEqual([]);
  });
});

describe("conditional undo", () => {
  type UndoRevision = { id: string; collection: string; entryId: string; data: Record<string, unknown> };
  type UndoServer = {
    status: string;
    slug: string | null;
    liveRevisionId: string | null;
    draftRevisionId: string | null;
    rev: string;
    revisions: Map<string, UndoRevision>;
    counter: number;
    writes: { put: number; publish: number; unpublish: number };
    hooks: {
      beforePut?: (server: UndoServer) => void;
      beforePutResponse?: (server: UndoServer) => void;
      beforePublish?: (server: UndoServer) => void;
      losePutResponse?: boolean;
      losePublishResponse?: boolean;
    };
  };

  function seedPublish(sqlite: Database.Database, liveBefore: string | null, liveAfter: string | null) {
    sqlite
      .prepare(
        "INSERT INTO site_publishes (id, site_id, collection, entry_id, title, action, live_before, live_after, author, created_at) VALUES ('pub-1', 'site-a', 'pages', 'pg_home', 'Home', 'publish', ?, ?, 'owner', '2026-12-14T00:00:00Z')",
      )
      .run(liveBefore, liveAfter);
  }

  function undoServer(
    liveBefore: string | null,
    liveAfter: string,
    liveData: Record<string, unknown>,
    beforeData?: Record<string, unknown>,
  ): UndoServer {
    const server: UndoServer = {
      status: "published",
      slug: "home",
      liveRevisionId: liveAfter,
      draftRevisionId: null,
      rev: "rev-live-1",
      revisions: new Map(),
      counter: 0,
      writes: { put: 0, publish: 0, unpublish: 0 },
      hooks: {},
    };
    server.revisions.set(liveAfter, { id: liveAfter, collection: "pages", entryId: "pg_home", data: liveData });
    if (liveBefore && beforeData) {
      server.revisions.set(liveBefore, { id: liveBefore, collection: "pages", entryId: "pg_home", data: beforeData });
    }
    return server;
  }

  function competingDraft(server: UndoServer, title = "Competing draft") {
    const id = `competing-${++server.counter}`;
    server.revisions.set(id, { id, collection: "pages", entryId: "pg_home", data: { title } });
    server.draftRevisionId = id;
    server.status = "published";
    server.rev = `rev-competing-${server.counter}`;
  }

  function liveDataOf(server: UndoServer): Record<string, unknown> | null {
    return server.liveRevisionId ? (server.revisions.get(server.liveRevisionId)?.data ?? null) : null;
  }

  function itemView(server: UndoServer) {
    const live = liveDataOf(server);
    const draft = server.draftRevisionId ? (server.revisions.get(server.draftRevisionId)?.data ?? null) : null;
    const draftContent = draft
      ? Object.fromEntries(Object.entries(draft).filter(([name]) => !name.startsWith("_")))
      : null;
    const data =
      server.status === "draft"
        ? draftContent
        : draftContent
          ? { ...(live ?? {}), ...draftContent }
          : live;
    return {
      id: "pg_home",
      slug: server.slug,
      status: server.status,
      data,
      ...(draft && server.status === "published" ? { liveData: live } : {}),
      liveRevisionId: server.liveRevisionId,
      draftRevisionId: server.draftRevisionId,
    };
  }

  function serveUndo(server: UndoServer) {
    state.api = async (path, method, body) => {
      const payload = (body ?? {}) as Record<string, unknown>;
      if (method === "GET" && path === "/_emdash/api/content/pages/pg_home") {
        return { item: itemView(server), _rev: server.rev };
      }
      if (method === "GET" && path.startsWith("/_emdash/api/revisions/")) {
        const id = decodeURIComponent(path.split("/").at(-1) ?? "");
        const revision = server.revisions.get(id);
        if (!revision) throw new SiteApiError(`GET ${path} → 404: {"error":{"code":"NOT_FOUND"}}`, 404);
        return { item: revision };
      }
      if (method === "PUT" && path === "/_emdash/api/content/pages/pg_home") {
        server.hooks.beforePut?.(server);
        if (payload._rev !== server.rev) throw new SiteApiError('PUT /_emdash/api/content/pages/pg_home → 409: {"error":{"code":"CONFLICT"}}', 409);
        const id = `undo-${++server.counter}`;
        const data: Record<string, unknown> = { ...(liveDataOf(server) ?? {}) };
        for (const [name, value] of Object.entries((payload.data ?? {}) as Record<string, unknown>)) {
          if (value === null) delete data[name];
          else data[name] = value;
        }
        if (typeof payload.slug === "string") data._slug = payload.slug;
        server.revisions.set(id, { id, collection: "pages", entryId: "pg_home", data });
        server.draftRevisionId = id;
        server.rev = `rev-staged-${server.counter}`;
        server.writes.put += 1;
        server.hooks.beforePutResponse?.(server);
        if (server.hooks.losePutResponse) {
          server.hooks.losePutResponse = false;
          throw new Error("PUT response was lost");
        }
        return { item: itemView(server), _rev: server.rev };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/publish") {
        server.hooks.beforePublish?.(server);
        if (payload._rev !== server.rev) {
          throw new SiteApiError('POST /_emdash/api/content/pages/pg_home/publish → 409: {"error":{"code":"CONFLICT"}}', 409);
        }
        if (!server.draftRevisionId) throw new SiteApiError("No draft to publish", 409);
        server.liveRevisionId = server.draftRevisionId;
        server.draftRevisionId = null;
        server.status = "published";
        server.rev = `rev-published-${++server.counter}`;
        server.writes.publish += 1;
        if (server.hooks.losePublishResponse) {
          server.hooks.losePublishResponse = false;
          throw new Error("POST publish response was lost");
        }
        return {
          item: {
            id: "pg_home",
            status: "published",
            liveRevisionId: server.liveRevisionId,
            draftRevisionId: null,
          },
          _rev: server.rev,
        };
      }
      if (method === "POST" && path === "/_emdash/api/content/pages/pg_home/unpublish") {
        if (payload._rev !== server.rev) {
          throw new SiteApiError('POST /_emdash/api/content/pages/pg_home/unpublish → 409: {"error":{"code":"CONFLICT"}}', 409);
        }
        const live = liveDataOf(server);
        const id = `draft-${++server.counter}`;
        if (live) server.revisions.set(id, { id, collection: "pages", entryId: "pg_home", data: { ...live } });
        server.draftRevisionId = id;
        server.liveRevisionId = null;
        server.status = "draft";
        server.rev = `rev-unpublished-${++server.counter}`;
        server.writes.unpublish += 1;
        return { item: { id: "pg_home", status: "draft", liveRevisionId: null, draftRevisionId: id }, _rev: server.rev };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
  }

  const undoRows = () =>
    state.sqlite!
      .prepare("SELECT action, live_before, live_after, reverses FROM site_publishes WHERE action = 'undo' ORDER BY rowid")
      .all() as { action: string; live_before: string | null; live_after: string | null; reverses: string | null }[];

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

  it("stages the historical revision with _rev and conditionally publishes that draft", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New", body: "Current" }, { title: "Old", body: "Historical" });
    serveUndo(server);

    await undoPublish(database, site, "pub-1", "owner");

    expect(state.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /_emdash/api/content/pages/pg_home",
      "GET /_emdash/api/revisions/live-rev-old",
      "PUT /_emdash/api/content/pages/pg_home",
      "GET /_emdash/api/revisions/undo-1",
      "POST /_emdash/api/content/pages/pg_home/publish",
    ]);
    expect(state.calls.find((call) => call.method === "PUT")?.body).toEqual({
      data: { title: "Old", body: "Historical" },
      _rev: "rev-live-1",
    });
    expect(state.calls.find((call) => call.path.endsWith("/publish"))?.body).toEqual({ _rev: "rev-staged-1" });
    expect(state.calls.some((call) => call.path.endsWith("/restore"))).toBe(false);
    expect(server.liveRevisionId).toBe("undo-1");
    expect(liveDataOf(server)).toEqual({ title: "Old", body: "Historical" });
    expect(server.draftRevisionId).toBeNull();
    expect(undoRows()).toEqual([{ action: "undo", live_before: null, live_after: "undo-1", reverses: "pub-1" }]);
  });

  it("stages the historical content exactly, clearing a live field the saved revision lacked", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer(
      "live-rev-old",
      "live-rev-after",
      { title: "New", extra: "Added later" },
      { title: "Old" },
    );
    serveUndo(server);

    await undoPublish(database, site, "pub-1", "owner");

    expect(state.calls.find((call) => call.method === "PUT")?.body).toEqual({
      data: { title: "Old", extra: null },
      _rev: "rev-live-1",
    });
    expect(liveDataOf(server)).toEqual({ title: "Old" });
  });

  it("refuses before writing when the saved revision has linked-entry selections the save cannot stage", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer(
      "live-rev-old",
      "live-rev-after",
      { title: "New" },
      { title: "Old", _references: { related: ["group-1"] } },
    );
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toThrow(/linked-entry selections/);

    expect(state.calls.some((call) => call.method !== "GET")).toBe(false);
    expect(server.writes).toEqual({ put: 0, publish: 0, unpublish: 0 });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(undoRows()).toEqual([]);
  });

  it("refuses a competing draft that is already waiting before staging and keeps it", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    competingDraft(server, "Competing draft");
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(state.calls.some((call) => call.method !== "GET")).toBe(false);
    expect(server.writes).toEqual({ put: 0, publish: 0, unpublish: 0 });
    expect(server.draftRevisionId).toBe("competing-1");
    expect(server.revisions.get("competing-1")?.data).toEqual({ title: "Competing draft" });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(undoRows()).toEqual([]);
  });

  it("refuses a competing edit that lands before staging is applied and never overwrites it", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.beforePut = (current) => competingDraft(current, "Competing draft");
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 0, publish: 0, unpublish: 0 });
    expect(server.draftRevisionId).toBe("competing-1");
    expect(server.revisions.get("competing-1")?.data).toEqual({ title: "Competing draft" });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(undoRows()).toEqual([]);
  });

  it("refuses a competing draft that lands after staging but before the PUT response hydration", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.beforePutResponse = (current) => competingDraft(current, "Competing draft");
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 1, publish: 0, unpublish: 0 });
    expect(state.calls.some((call) => call.path.endsWith("/publish"))).toBe(false);
    expect(server.draftRevisionId).toBe("competing-2");
    expect(server.revisions.get("competing-2")?.data).toEqual({ title: "Competing draft" });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(liveDataOf(server)).toEqual({ title: "New" });
    expect(undoRows()).toEqual([]);
  });

  it("refuses a same-content competing draft that adds staged references before the PUT response hydration", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.beforePutResponse = (current) => {
      const id = `competing-${++current.counter}`;
      current.revisions.set(id, {
        id,
        collection: "pages",
        entryId: "pg_home",
        data: { title: "Old", _references: { related: ["group-1"] } },
      });
      current.draftRevisionId = id;
      current.status = "published";
      current.rev = `rev-competing-${current.counter}`;
    };
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 1, publish: 0, unpublish: 0 });
    expect(state.calls.some((call) => call.path.endsWith("/publish"))).toBe(false);
    expect(server.draftRevisionId).toBe("competing-2");
    expect(server.revisions.get("competing-2")?.data).toEqual({
      title: "Old",
      _references: { related: ["group-1"] },
    });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(liveDataOf(server)).toEqual({ title: "New" });
    expect(undoRows()).toEqual([]);
  });

  it("refuses a competing edit between staging and publish and never publishes it", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.beforePublish = (current) => competingDraft(current, "Competing draft");
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 1, publish: 0, unpublish: 0 });
    expect(server.draftRevisionId).toBe("competing-2");
    expect(server.revisions.get("competing-2")?.data).toEqual({ title: "Competing draft" });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(liveDataOf(server)).toEqual({ title: "New" });
    expect(undoRows()).toEqual([]);
  });

  it("reconciles a lost staging response on retry and publishes the staged draft without staging again", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.losePutResponse = true;
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toThrow(/lost/);
    expect(server.writes).toEqual({ put: 1, publish: 0, unpublish: 0 });
    expect(server.draftRevisionId).toBe("undo-1");
    expect(undoRows()).toEqual([]);

    await undoPublish(database, site, "pub-1", "owner");

    expect(server.writes).toEqual({ put: 1, publish: 1, unpublish: 0 });
    expect(state.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    expect(state.calls.filter((call) => call.path.endsWith("/publish"))).toHaveLength(1);
    expect(state.calls.find((call) => call.path.endsWith("/publish"))?.body).toEqual({ _rev: "rev-staged-1" });
    expect(server.liveRevisionId).toBe("undo-1");
    expect(liveDataOf(server)).toEqual({ title: "Old" });
    expect(server.draftRevisionId).toBeNull();
    expect(undoRows()).toEqual([{ action: "undo", live_before: null, live_after: "undo-1", reverses: "pub-1" }]);
  });

  it("refuses a lost staging retry when a competing draft replaced the staged one", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.losePutResponse = true;
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toThrow(/lost/);
    competingDraft(server, "Competing draft");
    const competingId = server.draftRevisionId!;

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 1, publish: 0, unpublish: 0 });
    expect(state.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    expect(server.draftRevisionId).toBe(competingId);
    expect(server.revisions.get(competingId)?.data).toEqual({ title: "Competing draft" });
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(undoRows()).toEqual([]);
  });

  it("reconciles a lost publish response on retry without publishing again", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.losePublishResponse = true;
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toThrow(/lost/);
    expect(server.writes).toEqual({ put: 1, publish: 1, unpublish: 0 });
    expect(server.liveRevisionId).toBe("undo-1");
    expect(undoRows()).toEqual([]);

    await undoPublish(database, site, "pub-1", "owner");

    expect(server.writes).toEqual({ put: 1, publish: 1, unpublish: 0 });
    expect(state.calls.filter((call) => call.path.endsWith("/publish"))).toHaveLength(1);
    expect(server.liveRevisionId).toBe("undo-1");
    expect(liveDataOf(server)).toEqual({ title: "Old" });
    expect(server.draftRevisionId).toBeNull();
    expect(undoRows()).toEqual([{ action: "undo", live_before: null, live_after: "undo-1", reverses: "pub-1" }]);
  });

  it("refuses a lost publish retry when the live content moved on", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, "live-rev-old", "live-rev-after");
    const server = undoServer("live-rev-old", "live-rev-after", { title: "New" }, { title: "Old" });
    server.hooks.losePublishResponse = true;
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toThrow(/lost/);
    competingDraft(server, "Competing draft");
    const competingId = server.draftRevisionId!;
    server.liveRevisionId = competingId;
    server.draftRevisionId = null;
    server.rev = "rev-competing-live";

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(server.writes).toEqual({ put: 1, publish: 1, unpublish: 0 });
    expect(server.liveRevisionId).toBe(competingId);
    expect(liveDataOf(server)).toEqual({ title: "Competing draft" });
    expect(undoRows()).toEqual([]);
  });

  it("sends the current _rev when undo takes a never-published entry offline", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, null, "live-rev-after");
    const server = undoServer(null, "live-rev-after", { title: "New" });
    serveUndo(server);

    await undoPublish(database, site, "pub-1", "owner");

    expect(state.calls.find((call) => call.path.endsWith("/unpublish"))?.rawBody).toBe(JSON.stringify({ _rev: "rev-live-1" }));
    expect(server.liveRevisionId).toBeNull();
    expect(server.draftRevisionId).toBe("draft-1");
    expect(undoRows()).toEqual([{ action: "undo", live_before: null, live_after: null, reverses: "pub-1" }]);
  });

  it("refuses to take a never-published entry offline when a competing draft is waiting", async () => {
    const { database, sqlite } = world();
    seedPublish(sqlite, null, "live-rev-after");
    const server = undoServer(null, "live-rev-after", { title: "New" });
    competingDraft(server, "Competing draft");
    serveUndo(server);

    await expect(undoPublish(database, site, "pub-1", "owner")).rejects.toBeInstanceOf(PublishConflictError);

    expect(state.calls.some((call) => call.method !== "GET")).toBe(false);
    expect(server.writes.unpublish).toBe(0);
    expect(server.draftRevisionId).toBe("competing-1");
    expect(server.liveRevisionId).toBe("live-rev-after");
    expect(undoRows()).toEqual([]);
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

describe("a webmaster turn never publishes directly", () => {
  it("holds the touched entry as a pending change and sends no publish, even when called with an explicit first build", async () => {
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

    await finishTurn(database, siteRow, {} as never, turn, "Updated the page.", "owner", Promise.resolve(null), "asked");

    // No direct publish: the turn records the owner's approval instead.
    expect(state.calls.filter((call) => call.path.endsWith("/publish"))).toEqual([]);
    expect(sqlite.prepare("SELECT action, live_after FROM site_publishes").all()).toEqual([]);
    const pending = sqlite.prepare("SELECT id, status, calls_json FROM pending_changes").get() as {
      id: string;
      status: string;
      calls_json: string;
    };
    expect(pending.status).toBe("pending");
    expect(JSON.parse(pending.calls_json)).toMatchObject([
      {
        tool: "publish_draft",
        args: { collection: "pages", id: "home", title: "New" },
        expect: { live_revision: "live-1", draft_revision: "draft-1" },
      },
    ]);
  });
});
