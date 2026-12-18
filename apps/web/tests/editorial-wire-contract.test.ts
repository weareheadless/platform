import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { HttpEditorialClient } from "@/lib/editorial-client";
import type { ContentKind, EditorialGeneration } from "@/lib/content-jobs";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

/**
 * Cross-service contract tests against the sanitized Editorial producer fixtures.
 *
 * The seven sample JSONs under `fixtures/quality-wire/` are a one-time byte-identical export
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
  slug?: string;
  excerpt?: string;
  meta_title?: string;
  meta_description?: string;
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
  refusal?: unknown;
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
  rawPost?: Record<string, unknown>;
  rawPostState?: string;
  envelopeRefusal?: unknown;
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

function expectedArticleOutput(sample: QualityWireSample, locale: string) {
  const artifact = artifactOf(sample, locale);
  return {
    locale,
    title: artifact.title,
    body: artifact.body_markdown,
    hash: artifact.content_hash,
    ...(artifact.slug ? { slug: artifact.slug } : {}),
    ...(artifact.excerpt ? { excerpt: artifact.excerpt } : {}),
    ...(artifact.meta_title || artifact.meta_description
      ? {
          seo: {
            ...(artifact.meta_title ? { title: artifact.meta_title } : {}),
            ...(artifact.meta_description ? { description: artifact.meta_description } : {}),
          },
        }
      : {}),
  };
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
      // Retention-projection fixtures carry the stale raw post; conventional fixtures do not.
      if (sample.rawPost) return { status: 200, json: sample.rawPost };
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
    expect(run.result.outputs).toEqual([expectedArticleOutput(sample, "en")]);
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
    expect(run.result.outputs).toEqual([expectedArticleOutput(sample, "en")]);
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

describe("retention-projection envelope refusal contract", () => {
  const retentionFixtures = [
    "ready_then_evidence_deleted_en.json",
    "published_history_then_evidence_deleted_en.json",
  ] as const;

  it("honors the envelope refusal before any raw lookup and keeps the readable draft bounded", async () => {
    for (const filename of retentionFixtures) {
      const sample = structuredClone(loadSample(filename));
      expect(sample.envelope.refusal).toMatchObject({
        decision: "refuse",
        reason: "evidence_unavailable",
        retryable: false,
      });
      const rawPost = sample.rawPost as {
        state?: string;
        artifacts?: Record<string, { status?: string }>;
      };
      expect(rawPost.state).toBe(sample.rawPostState);
      expect(rawPost.artifacts?.en?.status).toBe("verified");

      const run = await observeSample(sample, sample.brief.locales, "article");
      expect(run.unauthorized, filename).toBe(0);
      expect(run.unexpected, filename).toEqual([]);
      expect(run.routes.envelope, filename).toBe(1);
      expect(run.routes.postRead, filename).toBe(0);
      expect(run.routes.artifact, filename).toEqual([]);

      const en = artifactOf(sample, "en");
      expect(run.result, filename).toMatchObject({
        state: "settled",
        postId: sample.envelope.requestId,
        assessment: "held",
        code: "evidence_unavailable",
        artifactHash: en.content_hash,
        outputs: [
          {
            locale: "en",
            title: en.title,
            body: en.body_markdown,
            hash: en.content_hash,
          },
        ],
        evidenceSummary: {
          aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
          locales: [{ locale: "en", supported: 2, unassessed: 0, unsupported: 0 }],
          assessmentReason: "evidence_unavailable",
        },
      });
      if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
      expect(run.result.detail, filename).toContain("retained source evidence is missing");
      expect(run.result.detail, filename).toContain("cannot be verified, approved or delivered");
      const serialized = JSON.stringify(run.result);
      for (const forbidden of ["src_wire_prices", "src_wire_supply", "corrupt for 2 source(s)", "SECRET"]) {
        expect(serialized, filename).not.toContain(forbidden);
      }
    }
  });

  it("stays held when published or contradictory verified statuses cover an envelope refusal", async () => {
    for (const filename of retentionFixtures) {
      const sample = structuredClone(loadSample(filename));
      sample.envelope.refusal = {
        ...(sample.envelope.refusal as Record<string, unknown>),
        rationale: "SECRET_ARBITRARY_REFUSAL_DETAIL",
      };
      sample.envelope.error = "SECRET_ARBITRARY_ERROR_DETAIL";
      sample.envelope.state = "published";
      sample.envelope.outcome = "completed";
      for (const artifact of sample.envelope.artifacts) artifact.status = "verified";
      const run = await observeSample(sample, sample.brief.locales, "article");
      expect(run.unexpected, filename).toEqual([]);
      expect(run.routes.postRead, filename).toBe(0);
      expect(run.routes.artifact, filename).toEqual([]);
      expect(run.result, filename).toMatchObject({
        state: "settled",
        postId: sample.envelope.requestId,
        assessment: "held",
        code: "evidence_unavailable",
      });
      if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
      expect(run.result.detail).not.toContain("SECRET");
      expect(JSON.stringify(run.result)).not.toContain("SECRET");
      expect(run.result.outputs[0]?.body.length).toBeGreaterThan(0);
    }
  });

  it("fails closed for every present malformed refusal and keeps legacy fallback only for an absent field", async () => {
    const malformed: { name: string; refusal: unknown }[] = [
      { name: "null", refusal: null },
      { name: "empty object", refusal: {} },
      { name: "array", refusal: [] },
      { name: "scalar", refusal: "evidence_unavailable" },
      { name: "blank scalar", refusal: "   " },
      { name: "blank reason", refusal: { decision: "refuse", reason: "   " } },
      { name: "blank decision and reason", refusal: { decision: "", reason: "" } },
      { name: "wrong decision", refusal: { decision: "allow", reason: "evidence_unavailable" } },
      { name: "non-string reason", refusal: { decision: "refuse", reason: 42 } },
    ];
    for (const entry of malformed) {
      const sample = structuredClone(loadSample("completed_verified_en.json"));
      // The clean fixture has positive supported counts and every artifact verified.
      expect(sample.envelope.evidence).toMatchObject({ status: "supported", supported: 2, unassessed: 0, unsupported: 0 });
      expect(sample.envelope.artifacts.every((artifact) => artifact.status === "verified")).toBe(true);
      sample.envelope.refusal = entry.refusal;
      const run = await observeSample(sample, sample.brief.locales, "article");
      expect(run.unauthorized, entry.name).toBe(0);
      expect(run.unexpected, entry.name).toEqual([]);
      expect(run.routes.envelope, entry.name).toBe(1);
      expect(run.routes.postRead, entry.name).toBe(0);
      expect(run.routes.artifact, entry.name).toEqual([]);
      expect(run.result, entry.name).toMatchObject({
        state: "settled",
        postId: sample.envelope.requestId,
        assessment: "held",
        code: "editorial_held",
        evidenceSummary: { assessmentReason: "assessment_held" },
      });
      if (run.result.state !== "settled") throw new Error(`expected settled, got ${run.result.state}`);
      expect(run.result.outputs, entry.name).toHaveLength(1);
      expect(run.result.outputs[0]?.body.length, entry.name).toBeGreaterThan(0);
      expect(run.result.detail, entry.name).toContain("cannot be verified, approved or delivered");
    }

    const absent = structuredClone(loadSample("completed_verified_en.json"));
    absent.envelope.state = "held";
    absent.envelope.outcome = "held";
    absent.envelope.error = "legacy held";
    delete absent.envelope.refusal;
    const legacy = await observeSample(absent, absent.brief.locales, "article");
    expect(legacy.unexpected).toEqual([]);
    expect(legacy.routes.postRead).toBe(1);
    expect(legacy.result).toMatchObject({ state: "held", code: "editorial_held" });
  });

  it("does not fall back to raw artifact reads when a refusal envelope has an empty document", async () => {
    const sample = structuredClone(loadSample("ready_then_evidence_deleted_en.json"));
    sample.envelope.artifacts[0]!.document = {};
    const run = await observeSample(sample, sample.brief.locales, "article");
    expect(run.unexpected).toEqual([]);
    expect(run.routes.postRead).toBe(0);
    expect(run.routes.artifact).toEqual([]);
    expect(run.result).toMatchObject({
      state: "settled",
      assessment: "held",
      code: "evidence_unavailable",
      outputs: [{ locale: "en", title: "", body: "", hash: sample.envelope.artifacts[0]!.hash }],
    });
  });

  it("keeps the legacy post refusal fallback when the envelope has no refusal", async () => {
    const sample = structuredClone(loadSample("completed_verified_en.json"));
    sample.envelope.state = "held";
    sample.envelope.outcome = "held";
    sample.envelope.error = "held by the editor";
    delete sample.envelope.refusal;
    const run = await observeSample(sample, sample.brief.locales, "article");
    expect(run.unexpected).toEqual([]);
    expect(run.routes.postRead).toBe(1);
    expect(run.result).toMatchObject({
      state: "held",
      postId: sample.envelope.requestId,
      code: "editorial_held",
    });
    if (run.result.state !== "held") throw new Error(`expected held, got ${run.result.state}`);
    expect(run.result.detail).toBe("held by the editor");
  });
});

describe("Q1e safe evidence summary from producer wire", () => {
  it("keeps aggregate and requested locale counts with bounded reasons for clean, partial and corrupt totals", async () => {
    const clean = await observeSample(loadSample("completed_verified_en_es_419.json"), ["es-419", "en"], "article");
    expect(clean.result).toMatchObject({
      state: "settled",
      assessment: "verified",
      evidenceSummary: {
        aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
        locales: [
          { locale: "es-419", supported: 2, unassessed: 0, unsupported: 0 },
          { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
        ],
      },
    });
    if (clean.result.state !== "settled") throw new Error(`expected settled, got ${clean.result.state}`);
    expect(clean.result.evidenceSummary?.assessmentReason).toBeUndefined();

    const partialSample = structuredClone(loadSample("completed_with_gaps_partial_en.json"));
    partialSample.envelope.evidence.note = "SECRET_PRODUCER_NOTE";
    partialSample.envelope.evidence.credential = "sk-secret";
    partialSample.envelope.evidence.locales = {
      ...partialSample.envelope.evidence.locales,
      "fr-FR": { status: "supported", supported: 9, unassessed: 0, unsupported: 0 },
    };
    const partial = await observeSample(partialSample, ["en"], "article");
    expect(partial.result).toMatchObject({
      state: "settled",
      assessment: "unassessed",
      evidenceSummary: {
        aggregate: { supported: 0, unassessed: 1, unsupported: 0 },
        locales: [{ locale: "en", supported: 0, unassessed: 1, unsupported: 0 }],
        assessmentReason: "evidence_partial",
      },
    });
    if (partial.result.state !== "settled") throw new Error(`expected settled, got ${partial.result.state}`);
    const partialSummary = JSON.stringify(partial.result.evidenceSummary);
    for (const forbidden of ["SECRET", "sk-secret", "fr-FR", "market softened", "status", "needs_input"]) {
      expect(partialSummary).not.toContain(forbidden);
    }

    const corruptSample = structuredClone(loadSample("completed_verified_en_es_419.json"));
    corruptSample.envelope.evidence.locales!["es-419"]!.supported = 9;
    corruptSample.envelope.evidence.locales!["fr-FR"] = { status: "supported", supported: 5, unassessed: 0, unsupported: 0 };
    corruptSample.envelope.evidence.credential = "SECRET_CREDENTIAL";
    const corrupt = await observeSample(corruptSample, ["en", "es-419"], "article");
    expect(corrupt.result).toMatchObject({
      state: "settled",
      assessment: "unassessed",
      evidenceSummary: {
        aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
        locales: [
          { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
          { locale: "es-419", supported: 9, unassessed: 0, unsupported: 0 },
        ],
        assessmentReason: "locale_evidence_incomplete",
      },
    });
    const corruptSummary = JSON.stringify(corrupt.result.state === "settled" ? corrupt.result.evidenceSummary : null);
    for (const forbidden of ["SECRET", "fr-FR", "status"]) expect(corruptSummary).not.toContain(forbidden);

    const malformedSample = structuredClone(loadSample("completed_verified_en_es_419.json"));
    malformedSample.envelope.evidence.locales!["es-419"]!.supported = "9" as unknown as number;
    const malformed = await observeSample(malformedSample, ["en", "es-419"], "article");
    expect(malformed.result).toMatchObject({
      state: "settled",
      assessment: "unassessed",
      evidenceSummary: {
        aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
        locales: [
          { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
          { locale: "es-419", unassessed: 0, unsupported: 0 },
        ],
        assessmentReason: "locale_evidence_incomplete",
      },
    });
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
