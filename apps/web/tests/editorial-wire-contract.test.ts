import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { HttpEditorialClient } from "@/lib/editorial-client";
import type { ContentKind, EditorialGeneration } from "@/lib/content-jobs";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

/**
 * Cross-service contract tests against the sanitized Editorial producer fixtures.
 *
 * The five sample JSONs under `fixtures/quality-wire/` are a one-time byte-identical export
 * (see its PROVENANCE.md); no test reads the Editorial repository or filesystem at runtime.
 * Each sample's request brief names the tenant and locales, its envelope is the body served by
 * `GET /v1/generations/{post}` and its per-locale `artifacts` map is the readback body served by
 * `GET /v1/posts/{post}/artifact/{locale}`. A local HTTP stub serves those routes and the real
 * `HttpEditorialClient.observe` reads them.
 */

const QUALITY_WIRE_TENANT = "quality-wire-demo";
const QUALITY_WIRE_TOKEN = "quality-wire-reader";
const FIXTURE_DIR = new URL("./fixtures/quality-wire/", import.meta.url);

type ArtifactBody = {
  locale: string;
  status: string;
  content_hash: string;
  title: string;
  body_markdown: string;
  evidence?: { status?: string };
  [key: string]: unknown;
};

type LocaleEvidence = {
  status?: string;
  supported?: number;
  unassessed?: number;
  unsupported?: number;
  [key: string]: unknown;
};

type EnvelopeEvidence = {
  status: string;
  supported: number;
  unassessed: number;
  unsupported: number;
  locales?: Record<string, LocaleEvidence>;
  [key: string]: unknown;
};

type EnvelopeArtifact = {
  locale: string;
  deliverable?: string;
  status?: string;
  hash?: string;
  document?: Record<string, unknown>;
  [key: string]: unknown;
};

type QualityWireEnvelope = {
  schemaVersion: string;
  requestId: string;
  tenant: string;
  state: string;
  outcome: string | null;
  artifactsAvailable: boolean;
  artifacts: EnvelopeArtifact[];
  evidence: EnvelopeEvidence;
  error: string;
  [key: string]: unknown;
};

type QualityWireSample = {
  schemaVersion: string;
  caseId: string;
  description: string;
  brief: {
    tenant: string;
    deliverable?: string;
    locales: string[];
    [key: string]: unknown;
  };
  envelope: QualityWireEnvelope;
  artifacts: Record<string, ArtifactBody>;
  expect: {
    postState: string;
    outcome: string | null;
    artifactsAvailable: boolean;
    evidenceStatus: string;
    deliveryState: string;
    locales: string[];
    artifactStatuses: Record<string, string>;
    artifactEvidenceStatuses: Record<string, string>;
  };
};

const stubs: Stub[] = [];

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

function loadSample(filename: string): QualityWireSample {
  return JSON.parse(readFileSync(new URL(filename, FIXTURE_DIR), "utf8")) as QualityWireSample;
}

function wireLocale(locale: string): string {
  return locale.trim().toLowerCase();
}

function artifactOf(sample: QualityWireSample, locale: string): ArtifactBody {
  const artifact = sample.artifacts[locale];
  if (!artifact) throw new Error(`fixture ${sample.caseId} has no ${locale} artifact`);
  return artifact;
}

type Observed = {
  result: EditorialGeneration;
  routes: { envelope: number; artifact: string[]; postRead: number };
  unexpected: string[];
  unauthorized: number;
};

async function observeSample(
  sample: QualityWireSample,
  requestedLocales: string[],
  contentKind: ContentKind = "article",
): Promise<Observed> {
  expect(sample.brief.tenant).toBe(QUALITY_WIRE_TENANT);
  expect(sample.envelope.tenant).toBe(QUALITY_WIRE_TENANT);
  const postId = sample.envelope.requestId;
  const requestedWireLocales = new Set(requestedLocales.map(wireLocale));
  const routes = { envelope: 0, artifact: [] as string[], postRead: 0 };
  const unexpected: string[] = [];
  let unauthorized = 0;

  const stub = await startStub((request): StubReply => {
    if (request.headers.authorization !== `Bearer ${QUALITY_WIRE_TOKEN}`) {
      unauthorized += 1;
      return { status: 401, json: { error: "unauthorized" } };
    }
    if (request.method !== "GET") {
      unexpected.push(`${request.method} ${request.pathname}`);
      return { status: 405, json: { error: "unexpected method" } };
    }
    if (request.pathname === `/v1/generations/${encodeURIComponent(postId)}`) {
      routes.envelope += 1;
      return { status: 200, json: sample.envelope };
    }
    if (request.pathname === `/v1/posts/${encodeURIComponent(postId)}`) {
      routes.postRead += 1;
      // The fixtures carry no typed refusal document; observe falls back to the envelope error.
      return { status: 404, json: { error: "not found" } };
    }
    const artifactPrefix = `/v1/posts/${encodeURIComponent(postId)}/artifact/`;
    if (request.pathname.startsWith(artifactPrefix)) {
      const locale = decodeURIComponent(request.pathname.slice(artifactPrefix.length));
      if (!requestedWireLocales.has(locale)) {
        unexpected.push(`${request.pathname} (locale not requested)`);
        return { status: 404, json: { error: "locale not requested" } };
      }
      const artifact = sample.artifacts[locale];
      if (!artifact) {
        unexpected.push(`${request.pathname} (no fixture artifact)`);
        return { status: 404, json: { error: "no artifact" } };
      }
      routes.artifact.push(locale);
      return { status: 200, json: artifact };
    }
    unexpected.push(`${request.method} ${request.pathname}`);
    return { status: 501, json: { error: "unexpected route" } };
  });
  stubs.push(stub);

  const client = new HttpEditorialClient({
    settings: async () => ({ baseUrl: stub.url, token: QUALITY_WIRE_TOKEN }),
    timeoutMs: 1000,
  });
  const result = await client.observe({
    generationKey: `generation-key-${sample.caseId}`,
    postId,
    contentKind,
    locales: requestedLocales,
    tenant: sample.brief.tenant,
  });
  return { result, routes, unexpected, unauthorized };
}

function isVerified(result: EditorialGeneration): boolean {
  return result.state === "settled" && result.assessment === "verified";
}

describe("quality-wire producer contract through HttpEditorialClient.observe", () => {
  it("verifies the single-locale control with the requested tenant, post and locale", async () => {
    const sample = loadSample("completed_verified_en.json");
    const run = await observeSample(sample, sample.brief.locales);
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.envelope).toBe(1);
    expect(run.routes.artifact.every((locale) => wireLocale(locale) === "en")).toBe(true);

    const en = artifactOf(sample, "en");
    expect(run.result).toMatchObject({
      state: "settled",
      postId: sample.envelope.requestId,
      assessment: "verified",
      artifactHash: en.content_hash,
    });
    if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
    expect(run.result.outputs).toEqual([
      {
        locale: "en",
        title: en.title,
        body: en.body_markdown,
        hash: en.content_hash,
      },
    ]);
  });

  it("verifies the paired control with es-419 requested first (reversed order)", async () => {
    const sample = loadSample("completed_verified_en_es_419.json");
    const requested = ["es-419", "en"];
    const run = await observeSample(sample, requested);
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.envelope).toBe(1);
    expect(run.routes.artifact.every((locale) => ["en", "es-419"].includes(wireLocale(locale)))).toBe(true);

    const en = artifactOf(sample, "en");
    const es = artifactOf(sample, "es-419");
    expect(en.content_hash).not.toBe(es.content_hash);
    expect(run.result).toMatchObject({
      state: "settled",
      postId: sample.envelope.requestId,
      assessment: "verified",
      // The platform's primary locale is English whichever order was requested.
      artifactHash: en.content_hash,
    });
    if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
    expect(run.result.outputs.map((output) => output.locale)).toEqual(["es-419", "en"]);
    expect(run.result.outputs.map((output) => output.hash)).toEqual([es.content_hash, en.content_hash]);
    expect(run.result.outputs[0]).toMatchObject({
      title: es.title,
      body: es.body_markdown,
      hash: es.content_hash,
    });
    expect(run.result.outputs[1]).toMatchObject({
      title: en.title,
      body: en.body_markdown,
      hash: en.content_hash,
    });
  });

  it("returns partial evidence as readable output but unassessed", async () => {
    const sample = loadSample("completed_with_gaps_partial_en.json");
    const run = await observeSample(sample, sample.brief.locales);
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.envelope).toBe(1);

    const en = artifactOf(sample, "en");
    expect(run.result).toMatchObject({
      state: "settled",
      postId: sample.envelope.requestId,
      assessment: "unassessed",
      artifactHash: en.content_hash,
    });
    if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
    expect(run.result.evidence).toMatchObject({ status: "partial", unassessed: 1 });
    expect(run.result.outputs).toEqual([
      {
        locale: "en",
        title: en.title,
        body: en.body_markdown,
        hash: en.content_hash,
      },
    ]);
    expect(run.result.outputs[0]?.body.length).toBeGreaterThan(0);
  });

  it("returns the held needs_input outcome without an artifact", async () => {
    const sample = loadSample("held_needs_input.json");
    const run = await observeSample(sample, sample.brief.locales);
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.envelope).toBe(1);
    expect(run.routes.artifact).toEqual([]);
    expect(run.routes.postRead).toBe(1);
    expect(sample.artifacts).toEqual({});

    expect(run.result).toMatchObject({
      state: "held",
      postId: sample.envelope.requestId,
      code: "editorial_held",
    });
    if (run.result.state !== "held") throw new Error(`expected held, got ${run.result.state}`);
    expect(run.result.detail).toContain("only 2 readable source(s); the brief requires 5");
  });

  it("returns the held unsupported-claims outcome with the preserved draft error", async () => {
    const sample = loadSample("unsupported_claims_held_en.json");
    const run = await observeSample(sample, sample.brief.locales);
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.envelope).toBe(1);
    expect(run.routes.artifact).toEqual([]);
    expect(run.routes.postRead).toBe(1);
    expect(artifactOf(sample, "en").content_hash).toBe("");
    expect(artifactOf(sample, "en").status).toBe("held");
    expect(sample.envelope.evidence).toMatchObject({ status: "unsupported", unsupported: 1 });

    expect(run.result).toMatchObject({
      state: "held",
      postId: sample.envelope.requestId,
      code: "editorial_held",
    });
    if (run.result.state !== "held") throw new Error(`expected held, got ${run.result.state}`);
    expect(run.result.detail).toMatch(/omission pass|unproved/i);
  });
});

describe("Q1d pinned deliverable and typed document identity", () => {
  it("accepts the producer article fallback when the envelope document is empty and identity matches", async () => {
    const sample = structuredClone(loadSample("completed_verified_en.json"));
    sample.envelope.artifacts[0]!.document = {};
    const run = await observeSample(sample, sample.brief.locales, "article");
    expect(run.unauthorized).toBe(0);
    expect(run.unexpected).toEqual([]);
    expect(run.routes.artifact).toEqual(["en"]);

    const en = artifactOf(sample, "en");
    expect(run.result).toMatchObject({
      state: "settled",
      postId: sample.envelope.requestId,
      assessment: "verified",
      artifactHash: en.content_hash,
    });
  });

  it("rejects a producer article whose envelope deliverable or typed document identity is wrong", async () => {
    const cases: { name: string; mutate: (sample: QualityWireSample) => void }[] = [
      {
        name: "wrong envelope deliverable",
        mutate: (sample) => {
          sample.envelope.artifacts[0]!.deliverable = "collection_entry";
        },
      },
      {
        name: "missing envelope deliverable",
        mutate: (sample) => {
          delete sample.envelope.artifacts[0]!.deliverable;
        },
      },
      {
        name: "wrong document kind",
        mutate: (sample) => {
          sample.envelope.artifacts[0]!.document!.kind = "collection_entry";
        },
      },
      {
        name: "missing document kind",
        mutate: (sample) => {
          delete sample.envelope.artifacts[0]!.document!.kind;
        },
      },
      {
        name: "conflicting document locale",
        mutate: (sample) => {
          sample.envelope.artifacts[0]!.document!.locale = "es-419";
        },
      },
      {
        name: "missing document schema version",
        mutate: (sample) => {
          delete sample.envelope.artifacts[0]!.document!.schemaVersion;
        },
      },
    ];
    for (const entry of cases) {
      const sample = structuredClone(loadSample("completed_verified_en.json"));
      entry.mutate(sample);
      const run = await observeSample(sample, sample.brief.locales, "article");
      expect(run.unexpected, entry.name).toEqual([]);
      expect(run.result, entry.name).toMatchObject({
        state: "failed",
        postId: sample.envelope.requestId,
        code: "editorial_bad_response",
      });
      expect(run.result, entry.name).not.toHaveProperty("outputs");
    }
  });

  it("rejects fallback artifact deliverable and document identity mismatches before storing outputs", async () => {
    const cases: { name: string; mutate: (sample: QualityWireSample) => void }[] = [
      {
        name: "wrong fallback deliverable",
        mutate: (sample) => {
          sample.artifacts.en!.deliverable = "collection_entry";
        },
      },
      {
        name: "missing fallback deliverable",
        mutate: (sample) => {
          delete sample.artifacts.en!.deliverable;
        },
      },
      {
        name: "wrong fallback document kind",
        mutate: (sample) => {
          (sample.artifacts.en!.document as Record<string, unknown>).kind = "collection_entry";
        },
      },
      {
        name: "missing fallback document locale",
        mutate: (sample) => {
          delete (sample.artifacts.en!.document as Record<string, unknown>).locale;
        },
      },
      {
        name: "missing fallback document schema version",
        mutate: (sample) => {
          delete (sample.artifacts.en!.document as Record<string, unknown>).schemaVersion;
        },
      },
    ];
    for (const entry of cases) {
      const sample = structuredClone(loadSample("completed_verified_en.json"));
      sample.envelope.artifacts[0]!.document = {};
      entry.mutate(sample);
      const run = await observeSample(sample, sample.brief.locales, "article");
      expect(run.unexpected, entry.name).toEqual([]);
      expect(run.routes.artifact, entry.name).toEqual(["en"]);
      expect(run.result, entry.name).toMatchObject({
        state: "failed",
        postId: sample.envelope.requestId,
        code: "editorial_bad_response",
      });
      expect(run.result, entry.name).not.toHaveProperty("outputs");
    }
  });
  it("rejects unsolicited translation wrappers and disguised inner documents on envelope and fallback", async () => {
    const base = loadSample("completed_verified_en.json");
    const inner = structuredClone(base.envelope.artifacts[0]!.document!);
    const wrapper = (payload?: Record<string, unknown>) => ({
      schemaVersion: "deliverable/1",
      kind: "translation",
      locale: "en",
      parent: { artifact_hash: "sha256:parent-artifact-1234" },
      targetKind: "article",
      ...(payload === undefined ? {} : { document: payload }),
    });
    const cases: { name: string; document: Record<string, unknown> }[] = [
      { name: "unexpected translation wrapping an original", document: wrapper(inner) },
      { name: "disguised wrong inner kind", document: wrapper({ ...inner, kind: "collection_entry" }) },
      { name: "disguised wrong inner locale", document: wrapper({ ...inner, locale: "es-419" }) },
      { name: "disguised wrong inner schema", document: wrapper({ ...inner, schemaVersion: "deliverable/2" }) },
      { name: "missing translation payload", document: wrapper() },
      { name: "nested translation wrapper", document: wrapper(wrapper(inner)) },
    ];
    for (const surface of ["envelope", "fallback"] as const) {
      for (const entry of cases) {
        const sample = structuredClone(base);
        if (surface === "envelope") {
          sample.envelope.artifacts[0]!.document = entry.document;
        } else {
          sample.envelope.artifacts[0]!.document = {};
          (sample.artifacts.en!.document as Record<string, unknown>) = entry.document;
        }
        const run = await observeSample(sample, sample.brief.locales, "article");
        const label = `${surface}: ${entry.name}`;
        expect(run.unexpected, label).toEqual([]);
        expect(run.routes.artifact, label).toEqual(surface === "fallback" ? ["en"] : []);
        expect(run.result, label).toMatchObject({
          state: "failed",
          postId: sample.envelope.requestId,
          code: "editorial_bad_response",
        });
        expect(run.result, label).not.toHaveProperty("outputs");
      }
    }
  });
});

describe("Q1c per-locale evidence mutations never verify", () => {
  function mutateBilingualEvidenceLocales(
    mutate: (locales: Record<string, LocaleEvidence>) => void,
  ): QualityWireSample {
    const sample = structuredClone(loadSample("completed_verified_en_es_419.json"));
    const locales = sample.envelope.evidence.locales;
    if (!locales) throw new Error("the bilingual fixture has no evidence.locales breakdown");
    mutate(locales);
    return sample;
  }

  it("does not verify when the bilingual locale breakdown is missing", async () => {
    const sample = mutateBilingualEvidenceLocales((locales) => {
      delete locales["es-419"];
    });
    expect(Object.keys(sample.envelope.evidence.locales ?? {})).toEqual(["en"]);
    expect(sample.envelope.evidence).toMatchObject({
      status: "supported",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
    });
    const run = await observeSample(sample, ["en", "es-419"]);
    expect(run.unexpected).toEqual([]);
    expect(isVerified(run.result)).toBe(false);
  });

  it("does not verify when locale support and unassessed count totals are swapped", async () => {
    const sample = mutateBilingualEvidenceLocales((locales) => {
      for (const entry of Object.values(locales)) {
        const supported = entry.supported;
        entry.supported = entry.unassessed;
        entry.unassessed = supported;
      }
    });
    expect(sample.envelope.evidence.locales).toMatchObject({
      en: { supported: 0, unassessed: 2, unsupported: 0 },
      "es-419": { supported: 0, unassessed: 2, unsupported: 0 },
    });
    expect(sample.envelope.evidence).toMatchObject({
      status: "supported",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
    });
    const run = await observeSample(sample, ["en", "es-419"]);
    expect(run.unexpected).toEqual([]);
    expect(isVerified(run.result)).toBe(false);
  });

  it("does not verify when one locale is unsupported despite a clean aggregate", async () => {
    const sample = mutateBilingualEvidenceLocales((locales) => {
      locales["es-419"] = {
        ...(locales["es-419"] ?? {}),
        status: "unsupported",
        supported: 0,
        unassessed: 0,
        unsupported: 2,
      };
    });
    expect(sample.envelope.evidence.locales?.["es-419"]).toMatchObject({
      status: "unsupported",
      supported: 0,
      unassessed: 0,
      unsupported: 2,
    });
    expect(sample.envelope.evidence).toMatchObject({
      status: "supported",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
    });
    const run = await observeSample(sample, ["en", "es-419"]);
    expect(run.unexpected).toEqual([]);
    expect(isVerified(run.result)).toBe(false);
  });

  it("does not verify when the locale breakdown is keyed by the wrong locale", async () => {
    const sample = mutateBilingualEvidenceLocales((locales) => {
      const es = locales["es-419"];
      if (es) {
        delete locales["es-419"];
        locales["es-ES"] = es;
      }
    });
    expect(Object.keys(sample.envelope.evidence.locales ?? {}).sort()).toEqual(["en", "es-ES"]);
    expect(sample.envelope.evidence).toMatchObject({
      status: "supported",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
    });
    const run = await observeSample(sample, ["en", "es-419"]);
    expect(run.unexpected).toEqual([]);
    expect(isVerified(run.result)).toBe(false);
  });
});
