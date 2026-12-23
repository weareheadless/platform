import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

// Workers has the Cache API; unit tests only need the default cache to exist.
globalThis.caches ??= { default: { match: async () => undefined, put: async () => undefined } };

const LABEL = "r7xk2m4qavb3htd5n";
const HOST = `${LABEL}.weareheadless.site`;
const IDENTITY = "rev-24556d3374a8";

function envWith({ mapped, serviceToken = "service-token" } = {}) {
  const reads = [];
  const dispatches = [];
  const sandboxCalls = [];
  return {
    reads,
    dispatches,
    sandboxCalls,
    env: {
      SITES_DOMAIN: "weareheadless.site",
      HOSTS: {
        get: async (key, options) => {
          reads.push({ key, options });
          return key === HOST ? mapped : null;
        },
      },
      SANDBOX_TOKEN: { get: async () => serviceToken },
      SANDBOX: {
        fetch: async (request) => {
          sandboxCalls.push(request);
          return new Response("review answer", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8", "x-preview-revision": IDENTITY, "set-cookie": "must-not-pass=1" },
          });
        },
      },
      SITES: {
        get: (name) => {
          dispatches.push(name);
          return { fetch: async () => new Response("site answer") };
        },
      },
    },
  };
}

test("a review label reads the host map without a cache TTL and forwards to the sandbox service binding", async () => {
  const h = envWith({ mapped: `review:workspace-astrid:${IDENTITY}` });
  const answer = await worker.fetch(
    new Request(`https://${HOST}/contacto?x=1`, {
      headers: {
        accept: "text/html",
        cookie: "session=caller-secret",
        authorization: "Bearer caller-secret",
        "x-sandbox-token": "forged",
        "x-tenant": "forged",
      },
    }),
    h.env,
    {},
  );
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "review answer");
  assert.equal(answer.headers.get("cache-control"), "no-store, no-transform");
  assert.equal(answer.headers.get("x-robots-tag"), "noindex");
  assert.equal(answer.headers.get("referrer-policy"), "no-referrer");
  assert.equal(answer.headers.get("x-preview-revision"), IDENTITY);
  assert.equal(answer.headers.get("set-cookie"), "must-not-pass=1");
  assert.deepEqual(h.reads, [{ key: HOST, options: undefined }]);
  assert.deepEqual(h.dispatches, []);
  assert.equal(h.sandboxCalls.length, 1);
  const sent = h.sandboxCalls[0];
  assert.equal(sent.url, `https://${HOST}/review-root/${IDENTITY}/contacto?x=1`);
  assert.equal(sent.method, "GET");
  assert.equal(sent.headers.get("x-sandbox-token"), "service-token");
  assert.equal(sent.headers.get("x-tenant"), "workspace-astrid");
  assert.equal(sent.headers.get("cookie"), null);
  assert.equal(sent.headers.get("authorization"), null);
  assert.equal(sent.headers.get("accept"), "text/html");
});

test("an unknown or malformed review label is 404 without probing a site Worker, and reviews are read-only", async () => {
  for (const mapped of [undefined, "", "review:only-tenant", "review:tenant:rev-bad", `site:${IDENTITY}`]) {
    const h = envWith({ mapped });
    const answer = await worker.fetch(new Request(`https://${HOST}/`), h.env, {});
    assert.equal(answer.status, 404, String(mapped));
    assert.equal(answer.headers.get("cache-control"), "no-store, no-transform");
    assert.deepEqual(h.dispatches, []);
    assert.equal(h.sandboxCalls.length, 0);
  }

  const h = envWith({ mapped: `review:workspace-astrid:${IDENTITY}` });
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const answer = await worker.fetch(new Request(`https://${HOST}/`, { method }), h.env, {});
    assert.equal(answer.status, 405, method);
    assert.equal(answer.headers.get("allow"), "GET, HEAD");
    assert.equal(answer.headers.get("cache-control"), "no-store, no-transform");
  }
  assert.deepEqual(h.reads, []);
  assert.equal(h.sandboxCalls.length, 0);
});

test("an ordinary site host still dispatches to its site Worker through the cached host map", async () => {
  const calls = [];
  const env = {
    SITES_DOMAIN: "weareheadless.site",
    HOSTS: {
      get: async (key, options) => {
        calls.push({ key, options });
        return key === "canonical:site-a" ? null : null;
      },
    },
    SITES: {
      get: (name) => {
        calls.push(name);
        return { fetch: async () => new Response("site answer", { status: 200, headers: { "content-type": "text/plain" } }) };
      },
    },
    SANDBOX_TOKEN: { get: async () => "service-token" },
    SANDBOX: { fetch: async () => new Response("unexpected") },
  };
  const answer = await worker.fetch(new Request("https://site-a.weareheadless.site/"), env, { ctxWaitUntil: () => {} });
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "site answer");
  assert.ok(calls.includes("wh-site-site-a"));
});

const WORKING_LABEL = "w7xk2m4qavb3htd5n";
const WORKING_HOST = `${WORKING_LABEL}.weareheadless.site`;

test("a working host reads the host map and forwards natively to the sandbox working-root route", async () => {
  const reads = [];
  const calls = [];
  const env = {
    SITES_DOMAIN: "weareheadless.site",
    HOSTS: {
      get: async (key, options) => {
        reads.push({ key, options });
        return key === WORKING_HOST ? "working:workspace-astrid:site-a" : null;
      },
    },
    SANDBOX_TOKEN: { get: async () => "service-token" },
    SANDBOX: {
      fetch: async (request) => {
        calls.push(request);
        return new Response("live page", { status: 200, headers: { "content-type": "text/html; charset=utf-8", "x-preview-state": "live" } });
      },
    },
    SITES: {
      get: () => {
        throw new Error("a working host must not probe a site Worker");
      },
    },
  };
  const answer = await worker.fetch(
    new Request(`https://${WORKING_HOST}/contacto?x=1`, {
      headers: {
        accept: "text/html",
        authorization: "Bearer caller-secret",
        cookie: "session=caller-secret",
        "x-sandbox-token": "forged",
        "x-tenant": "forged",
      },
    }),
    env,
    {},
  );
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "live page");
  assert.equal(answer.headers.get("cache-control"), "no-store, no-transform");
  assert.equal(answer.headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(reads, [{ key: WORKING_HOST, options: undefined }]);
  assert.equal(calls.length, 1);
  const sent = calls[0];
  assert.equal(sent.url, `https://${WORKING_HOST}/working-root/site-a/contacto?x=1`);
  assert.equal(sent.method, "GET");
  assert.equal(sent.headers.get("x-sandbox-token"), "service-token");
  assert.equal(sent.headers.get("x-tenant"), "workspace-astrid");
  assert.equal(sent.headers.get("authorization"), null);
  assert.equal(sent.headers.get("cookie"), null);
});

test("an unknown or malformed working host is 404 without probing a site Worker, and writes are refused", async () => {
  for (const mapped of [undefined, "", "working:only-tenant", "working:tenant:../x", "review:tenant:rev-24556d3374a8"]) {
    const h = envWith({ mapped });
    const answer = await worker.fetch(new Request(`https://${WORKING_HOST}/`), h.env, {});
    assert.equal(answer.status, 404, String(mapped));
    assert.deepEqual(h.dispatches, []);
    assert.equal(h.sandboxCalls.length, 0);
  }
  const h = envWith({ mapped: "working:workspace-astrid:site-a" });
  const write = await worker.fetch(new Request(`https://${WORKING_HOST}/`, { method: "POST" }), h.env, {});
  assert.equal(write.status, 405);
  assert.equal(write.headers.get("allow"), "GET, HEAD");
  assert.equal(h.sandboxCalls.length, 0);
});

for (const message of ["Worker not found.", "this worker has been deleted via a force-delete"]) {
  test(`a site whose Worker is gone answers the no-site page (${message})`, async () => {
    const h = envWith({});
    h.env.SITES.get = () => ({
      fetch: async () => {
        throw new Error(message);
      },
    });
    const answer = await worker.fetch(new Request("https://deleted-site-1a2b.weareheadless.site/"), h.env, { waitUntil() {} });
    assert.equal(answer.status, 404);
    assert.match(await answer.text(), /No site here/);
  });
}
