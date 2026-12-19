import { describe, expect, it, vi } from "vitest";

import {
  RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
  createPlatformResearchAssessmentLookup,
  type ConfirmedPlatformProfile,
  type ImmutableResearchAssessment,
  type PlatformResearchAssessmentReads,
  type PlatformResearchCoverageSnapshot,
  type ResearchAssessmentLookupResponse,
  type ValidatedProviderReadReceipt,
} from "@/lib/editorial-research-assessment-lookup";
import {
  RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES,
  RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_RESPONSE_BYTES,
  RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH,
  createResearchAssessmentLookupServiceHandler,
} from "@/lib/editorial-research-assessment-lookup-service";

const SERVICE_TOKEN = "research-assessment-lookup-service-token";
const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const RUN_ID = "run_api_fixture_findings_independent_provenance";
const PROFILE_ID = "p_cinderport_desk";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const ASSIGNMENT_ID = "post_api_fixture_independent";
const TOPIC_IDENTITY = "cinderport:inner-harbour-berthing-fees:2027";
const QUESTION =
  "What changed in Cinderport inner harbour commercial berthing fees for independent cargo barge operators from May 2027, and what should they budget for?";
const COMPANION_DIGEST = "sha256:e9aa95c17b600100f8f0cde781b637cba524f961ba61861d509048d0793f157c";
const COVERAGE_SNAPSHOT_ID = "cov_cinderport_1";
const COVERAGE_REVISION = "cov_rev_1";
const COVERAGE_OBSERVED = "2027-04-05T09:30:00Z";
const COVERAGE_EXPIRES = "2027-04-06T09:30:00Z";
const CONTEXT_EXPIRY = "2027-04-06T10:00:00Z";
const CANONICAL_ID = "guide_cinderport_berthing_fees";
const FINDING_KEY = "mkt_find:0f70465864574202efa1b132";
const FINDING_VALUE =
  "Cinderport's 2027 inner harbour commercial berthing fee for visiting cargo barges rises from £48 to £56 per metre per day from 1 May 2027, and the separate £12 weekly waste-handling charge is withdrawn from the same date.";

type ReaderName =
  | "readAssignments"
  | "readConfirmedProfile"
  | "readProviderReadReceipt"
  | "readCoverage";
type ReadCall = { reader: ReaderName; scope: unknown };

function baseAssignment(
  overrides: Partial<ImmutableResearchAssessment> = {},
): ImmutableResearchAssessment {
  return {
    tenantId: TENANT,
    siteId: SITE,
    runId: RUN_ID,
    assignmentId: ASSIGNMENT_ID,
    eligible: true,
    purpose: "article",
    question: QUESTION,
    changeLed: true,
    topicIdentity: TOPIC_IDENTITY,
    contextExpiry: CONTEXT_EXPIRY,
    profileId: PROFILE_ID,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    target: null,
    manifestId: "",
    ...overrides,
  };
}

function baseProfile(overrides: Partial<ConfirmedPlatformProfile> = {}): ConfirmedPlatformProfile {
  return {
    tenantId: TENANT,
    siteId: SITE,
    id: PROFILE_ID,
    revision: PROFILE_REVISION,
    hash: PROFILE_HASH,
    confirmed: true,
    ...overrides,
  };
}

function baseReceipt(
  overrides: Partial<ValidatedProviderReadReceipt> = {},
): ValidatedProviderReadReceipt {
  return {
    tenantId: TENANT,
    siteId: SITE,
    runId: RUN_ID,
    assignmentId: ASSIGNMENT_ID,
    question: QUESTION,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    companion: { status: "present", digest: COMPANION_DIGEST },
    ...overrides,
  };
}

function baseCoverage(
  overrides: Partial<PlatformResearchCoverageSnapshot> = {},
): PlatformResearchCoverageSnapshot {
  return {
    tenantId: TENANT,
    siteId: SITE,
    topicIdentity: TOPIC_IDENTITY,
    snapshotId: COVERAGE_SNAPSHOT_ID,
    revision: COVERAGE_REVISION,
    complete: true,
    observedAt: COVERAGE_OBSERVED,
    expiresAt: COVERAGE_EXPIRES,
    items: [
      {
        canonicalId: CANONICAL_ID,
        revision: "r3",
        topicIdentity: TOPIC_IDENTITY,
        facts: [{ key: FINDING_KEY, value: FINDING_VALUE, scope: "", qualification: "" }],
        aliases: [],
        locales: ["en"],
        adapters: [],
      },
    ],
    ...overrides,
  };
}

function syntheticReads(
  options: {
    assignments?: readonly ImmutableResearchAssessment[] | null;
    profile?: ConfirmedPlatformProfile | null;
    receipt?: ValidatedProviderReadReceipt | null;
    coverage?: PlatformResearchCoverageSnapshot | null;
  } = {},
): { reads: PlatformResearchAssessmentReads; calls: ReadCall[] } {
  const calls: ReadCall[] = [];
  const reads: PlatformResearchAssessmentReads = {
    readAssignments: async (scope) => {
      calls.push({ reader: "readAssignments", scope });
      return options.assignments === undefined ? [baseAssignment()] : options.assignments;
    },
    readConfirmedProfile: async (scope) => {
      calls.push({ reader: "readConfirmedProfile", scope });
      return options.profile === undefined ? baseProfile() : options.profile;
    },
    readProviderReadReceipt: async (scope) => {
      calls.push({ reader: "readProviderReadReceipt", scope });
      return options.receipt === undefined ? baseReceipt() : options.receipt;
    },
    readCoverage: async (scope) => {
      calls.push({ reader: "readCoverage", scope });
      return options.coverage === undefined ? baseCoverage() : options.coverage;
    },
  };
  return { reads, calls };
}

function request(
  options: {
    token?: string | null;
    method?: string;
    url?: string;
    body?: string;
    rawBody?: Uint8Array;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.token !== null) {
    headers.set("authorization", `Bearer ${options.token ?? SERVICE_TOKEN}`);
  }
  const method = options.method ?? "POST";
  const init: RequestInit = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body =
      options.rawBody ?? options.body ?? JSON.stringify({ tenantId: TENANT, runId: RUN_ID });
  }
  return new Request(
    options.url ?? `https://platform.test${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}`,
    init,
  );
}

function handlerFor(reads: PlatformResearchAssessmentReads): {
  handler: ReturnType<typeof createResearchAssessmentLookupServiceHandler>;
  producer: ReturnType<typeof vi.fn>;
} {
  const producer = vi.fn(createPlatformResearchAssessmentLookup(reads));
  return {
    handler: createResearchAssessmentLookupServiceHandler({
      producer,
      serviceToken: SERVICE_TOKEN,
    }),
    producer,
  };
}

function expectNoStore(response: Response): void {
  expect(response.headers.get("cache-control")).toContain("no-store");
}

describe("unregistered authenticated research-assessment lookup service handler", () => {
  it("requires an injected producer", () => {
    expect(() =>
      createResearchAssessmentLookupServiceHandler({
        producer: undefined as never,
        serviceToken: SERVICE_TOKEN,
      }),
    ).toThrow(TypeError);
  });

  it("returns the injected producer's strict lookup JSON for a strict authenticated request", async () => {
    const { reads, calls } = syntheticReads();
    const { handler, producer } = handlerFor(reads);
    const response = await handler(request());
    expect(response.status).toBe(200);
    expectNoStore(response);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const text = await response.text();
    expect(text).not.toContain(SERVICE_TOKEN);
    const body = JSON.parse(text) as ResearchAssessmentLookupResponse;
    expect(body).toMatchObject({
      schemaVersion: RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
      tenantId: TENANT,
      runId: RUN_ID,
      siteId: SITE,
    });
    expect(body.assignments).toHaveLength(1);
    expect(body.assignments[0]?.coverage).not.toHaveProperty("topicIdentity");
    expect(producer).toHaveBeenCalledTimes(1);
    expect(producer).toHaveBeenCalledWith(TENANT, RUN_ID);
    expect(calls).toEqual([
      { reader: "readAssignments", scope: { tenantId: TENANT, runId: RUN_ID } },
      { reader: "readConfirmedProfile", scope: { tenantId: TENANT, siteId: SITE } },
      {
        reader: "readProviderReadReceipt",
        scope: { tenantId: TENANT, siteId: SITE, runId: RUN_ID },
      },
      {
        reader: "readCoverage",
        scope: { tenantId: TENANT, siteId: SITE, topicIdentity: TOPIC_IDENTITY },
      },
    ]);
  });

  it("denies missing or wrong service credentials before any producer read and never logs credentials", async () => {
    const { reads, calls } = syntheticReads();
    const { handler, producer } = handlerFor(reads);
    const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = consoleMethods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    try {
      for (const [label, options, status, error] of [
        ["missing bearer", { token: null }, 401, "unauthorized"],
        [
          "malformed scheme",
          { token: null, headers: { authorization: `Basic ${SERVICE_TOKEN}` } },
          401,
          "unauthorized",
        ],
        ["empty bearer", { token: null, headers: { authorization: "Bearer " } }, 401, "unauthorized"],
        ["wrong bearer", { token: "wrong-service-token" }, 403, "forbidden"],
      ] as const) {
        const response = await handler(request(options));
        expect(response.status, label).toBe(status);
        expectNoStore(response);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error });
        expect(text).not.toContain(SERVICE_TOKEN);
        expect(text).not.toContain("wrong-service-token");
      }
      expect(producer).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();

      const unconfigured = createResearchAssessmentLookupServiceHandler({
        producer,
        serviceToken: "",
      });
      const response = await unconfigured(request());
      expect(response.status).toBe(500);
      expectNoStore(response);
      expect(JSON.parse(await response.text())).toEqual({ error: "service_unavailable" });
      expect(producer).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("rejects malformed route, method, body and oversized requests before producer reads", async () => {
    const { reads, calls } = syntheticReads();
    const { handler, producer } = handlerFor(reads);
    const oversized = JSON.stringify({
      tenantId: TENANT,
      runId: RUN_ID,
      pad: "x".repeat(RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES),
    });
    const cases: Array<[string, Request, number, string]> = [
      [
        "wrong method",
        request({ method: "GET", body: "" }),
        405,
        "method_not_allowed",
      ],
      [
        "wrong path",
        request({ url: "https://platform.test/v1/research-assessment-lookups-other" }),
        404,
        "not_found",
      ],
      [
        "query not accepted",
        request({
          url: `https://platform.test${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}?tenantId=${TENANT}`,
        }),
        400,
        "invalid_request",
      ],
      ["empty body", request({ body: "" }), 400, "invalid_request"],
      ["invalid JSON", request({ body: "{" }), 400, "invalid_request"],
      ["non-object", request({ body: "[]" }), 400, "invalid_request"],
      [
        "missing runId",
        request({ body: JSON.stringify({ tenantId: TENANT }) }),
        400,
        "invalid_request",
      ],
      [
        "extra lookup field",
        request({
          body: JSON.stringify({ tenantId: TENANT, runId: RUN_ID, lookup: { tenantId: OTHER_TENANT } }),
        }),
        400,
        "invalid_request",
      ],
      [
        "non-string identifier",
        request({ body: JSON.stringify({ tenantId: TENANT, runId: 42 }) }),
        400,
        "invalid_request",
      ],
      [
        "invalid identifier pattern",
        request({ body: JSON.stringify({ tenantId: "../other", runId: RUN_ID }) }),
        400,
        "invalid_request",
      ],
      [
        "overlong identifier",
        request({ body: JSON.stringify({ tenantId: "t".repeat(121), runId: RUN_ID }) }),
        400,
        "invalid_request",
      ],
      ["oversized streaming body", request({ body: oversized }), 413, "request_too_large"],
      [
        "oversized content-length",
        request({
          body: JSON.stringify({ tenantId: TENANT, runId: RUN_ID }),
          headers: { "content-length": String(RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES + 1) },
        }),
        413,
        "request_too_large",
      ],
      ["invalid UTF-8", request({ rawBody: new Uint8Array([0xff, 0xfe]) }), 400, "invalid_request"],
    ];
    for (const [label, req, status, error] of cases) {
      const response = await handler(req);
      expect(response.status, label).toBe(status);
      expectNoStore(response);
      expect(JSON.parse(await response.text()), label).toEqual({ error });
      if (label === "wrong method") expect(response.headers.get("allow")).toBe("POST");
    }
    expect(producer).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("maps no eligible assignment to a generic 404 and foreign or ambiguous lookups to a generic 503", async () => {
    const missing = syntheticReads({ assignments: [] });
    const missingHandler = handlerFor(missing.reads);
    const missingResponse = await missingHandler.handler(request());
    expect(missingResponse.status).toBe(404);
    expectNoStore(missingResponse);
    expect(JSON.parse(await missingResponse.text())).toEqual({ error: "not_found" });
    expect(missing.calls.map((call) => call.reader)).toEqual(["readAssignments"]);

    const foreign = syntheticReads({ assignments: [baseAssignment({ tenantId: OTHER_TENANT })] });
    const foreignHandler = handlerFor(foreign.reads);
    const foreignResponse = await foreignHandler.handler(request());
    expect(foreignResponse.status).toBe(503);
    expectNoStore(foreignResponse);
    const foreignText = await foreignResponse.text();
    expect(JSON.parse(foreignText)).toEqual({ error: "lookup_unavailable" });
    expect(foreignText).not.toContain(OTHER_TENANT);
    expect(foreignText).not.toContain(QUESTION);
    expect(foreign.calls.map((call) => call.reader)).toEqual(["readAssignments"]);

    const ambiguous = syntheticReads({
      assignments: [
        baseAssignment({ assignmentId: "post_api_fixture_a" }),
        baseAssignment({ assignmentId: "post_api_fixture_b" }),
      ],
    });
    const ambiguousHandler = handlerFor(ambiguous.reads);
    const ambiguousResponse = await ambiguousHandler.handler(request());
    expect(ambiguousResponse.status).toBe(503);
    expectNoStore(ambiguousResponse);
    const ambiguousText = await ambiguousResponse.text();
    expect(JSON.parse(ambiguousText)).toEqual({ error: "lookup_unavailable" });
    expect(ambiguousText).not.toContain("post_api_fixture_a");
    expect(ambiguousText).not.toContain("post_api_fixture_b");
    expect(ambiguous.calls.map((call) => call.reader)).toEqual(["readAssignments"]);
  });

  it("rejects malformed producer responses parsed back from the exact response bytes", async () => {
    const { reads } = syntheticReads();
    const base = await createPlatformResearchAssessmentLookup(reads)(TENANT, RUN_ID);
    expect(base).not.toBeNull();
    if (!base) return;
    const clone = (): ResearchAssessmentLookupResponse => structuredClone(base);
    const mutate = (fn: (value: Record<string, unknown>) => void): unknown => {
      const value = clone() as unknown as Record<string, unknown>;
      fn(value);
      return value;
    };
    const assignmentOf = (value: Record<string, unknown>): Record<string, unknown> =>
      (value.assignments as Record<string, unknown>[])[0]!;
    const extraSecret = "SECRET-MALFORMED-RESPONSE";

    const cases: Array<[string, unknown]> = [
      ["wrong schema version", { ...clone(), schemaVersion: "research-assessment-lookup/2" }],
      ["extra top-level field", { ...clone(), extra: extraSecret }],
      [
        "extra profile field",
        { ...clone(), profile: { ...clone().profile, extra: extraSecret } },
      ],
      ["missing profile", mutate((value) => delete value.profile)],
      ["empty assignments", { ...clone(), assignments: [] }],
      [
        "ambiguous two assignments",
        (() => {
          const value = clone();
          const second = structuredClone(value.assignments[0]!);
          second.assignmentId = "post_api_fixture_duplicate";
          return { ...value, assignments: [value.assignments[0]!, second] };
        })(),
      ],
      [
        "ineligible assignment",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          assignmentOf(value).eligible = false;
          return value;
        })(),
      ],
      [
        "extra assignment field",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          assignmentOf(value).extra = extraSecret;
          return value;
        })(),
      ],
      [
        "missing required assignment field",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          delete assignmentOf(value).contextExpiry;
          return value;
        })(),
      ],
      [
        "malformed companion digest",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          assignmentOf(value).companion = { status: "present", digest: null };
          return value;
        })(),
      ],
      [
        "extra coverage field",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          const coverage = assignmentOf(value).coverage as Record<string, unknown>;
          coverage.extra = extraSecret;
          return value;
        })(),
      ],
      [
        "reversed coverage window",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          const coverage = assignmentOf(value).coverage as Record<string, unknown>;
          coverage.expiresAt = coverage.observedAt;
          return value;
        })(),
      ],
      [
        "extra coverage item field",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          const coverage = assignmentOf(value).coverage as Record<string, unknown>;
          const items = coverage.items as Record<string, unknown>[];
          items[0]!.extra = extraSecret;
          return value;
        })(),
      ],
      [
        "malformed coverage fact type",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          const coverage = assignmentOf(value).coverage as Record<string, unknown>;
          const items = coverage.items as Record<string, unknown>[];
          const facts = items[0]!.facts as Record<string, unknown>[];
          facts[0]!.scope = 7;
          return value;
        })(),
      ],
      [
        "target with missing coverage item",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          assignmentOf(value).target = { canonicalId: "missing_target", revision: "r3" };
          return value;
        })(),
      ],
      [
        "target with null coverage",
        (() => {
          const value = clone() as unknown as Record<string, unknown>;
          assignmentOf(value).target = { canonicalId: CANONICAL_ID, revision: "r3" };
          assignmentOf(value).coverage = null;
          return value;
        })(),
      ],
    ];

    const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = consoleMethods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    try {
      for (const [label, lookup] of cases) {
        const handler = createResearchAssessmentLookupServiceHandler({
          producer: async () => lookup as ResearchAssessmentLookupResponse,
          serviceToken: SERVICE_TOKEN,
        });
        const response = await handler(request());
        expect(response.status, label).toBe(503);
        expectNoStore(response);
        const text = await response.text();
        expect(JSON.parse(text), label).toEqual({ error: "lookup_unavailable" });
        expect(text, label).not.toContain(extraSecret);
        expect(text, label).not.toContain(SERVICE_TOKEN);
        expect(text, label).not.toContain(QUESTION);
      }
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("rejects producer responses whose tenant, run, nested coverage scope or site is not exactly the requested scope", async () => {
    const { reads } = syntheticReads();
    const base = await createPlatformResearchAssessmentLookup(reads)(TENANT, RUN_ID);
    expect(base).not.toBeNull();
    if (!base) return;
    const clone = (): ResearchAssessmentLookupResponse => structuredClone(base);
    const assignmentOf = (value: ResearchAssessmentLookupResponse) => value.assignments[0]!;
    const cases: Array<[string, ResearchAssessmentLookupResponse]> = [
      ["foreign top-level tenant", { ...clone(), tenantId: OTHER_TENANT }],
      ["mismatched top-level run", { ...clone(), runId: "run_other_tenant" }],
      [
        "foreign coverage scope tenant",
        (() => {
          const value = clone();
          assignmentOf(value).coverage!.scope.tenantId = OTHER_TENANT;
          return value;
        })(),
      ],
      [
        "foreign coverage scope site",
        (() => {
          const value = clone();
          assignmentOf(value).coverage!.scope.siteId = "s_other_site";
          return value;
        })(),
      ],
      [
        "response site disagrees with coverage scope",
        (() => {
          const value = clone();
          value.siteId = "s_other_site";
          return value;
        })(),
      ],
      [
        "coverage item topic differs from target pin",
        (() => {
          const value = clone();
          const assignment = assignmentOf(value);
          assignment.target = { canonicalId: CANONICAL_ID, revision: "r3" };
          assignment.coverage!.items[0]!.topicIdentity = "cinderport:other-topic:2027";
          return value;
        })(),
      ],
    ];
    for (const [label, lookup] of cases) {
      const handler = createResearchAssessmentLookupServiceHandler({
        producer: async () => lookup,
        serviceToken: SERVICE_TOKEN,
      });
      const response = await handler(request());
      expect(response.status, label).toBe(503);
      expectNoStore(response);
      const text = await response.text();
      expect(JSON.parse(text), label).toEqual({ error: "lookup_unavailable" });
      expect(text, label).not.toContain(OTHER_TENANT);
      expect(text, label).not.toContain("run_other_tenant");
      expect(text, label).not.toContain("s_other_site");
      expect(text, label).not.toContain(SERVICE_TOKEN);
    }
  });

  it("validates the serialized bytes so toJSON replacements cannot bypass scope, ambiguity or extra-field checks", async () => {
    const { reads } = syntheticReads();
    const base = await createPlatformResearchAssessmentLookup(reads)(TENANT, RUN_ID);
    expect(base).not.toBeNull();
    if (!base) return;
    const clone = (): ResearchAssessmentLookupResponse => structuredClone(base);
    const secretExtra = "SECRET-TOJSON-EXTRA";
    const swaps: Array<[string, unknown, string | null]> = [
      [
        "foreign tenant replacement",
        {
          ...clone(),
          toJSON: () => ({ ...clone(), tenantId: OTHER_TENANT }),
        },
        OTHER_TENANT,
      ],
      [
        "foreign run replacement",
        {
          ...clone(),
          toJSON: () => ({ ...clone(), runId: "run_swapped_by_tojson" }),
        },
        "run_swapped_by_tojson",
      ],
      [
        "extra field replacement",
        {
          ...clone(),
          toJSON: () => ({ ...clone(), extra: secretExtra }),
        },
        secretExtra,
      ],
      [
        "ambiguous replacement",
        {
          ...clone(),
          toJSON: () => {
            const value = clone();
            const second = structuredClone(value.assignments[0]!);
            second.assignmentId = "post_swapped_duplicate";
            return { ...value, assignments: [value.assignments[0]!, second] };
          },
        },
        "post_swapped_duplicate",
      ],
      [
        "malformed replacement",
        {
          ...clone(),
          toJSON: () => ({
            ...clone(),
            profile: { ...clone().profile, extra: secretExtra },
          }),
        },
        secretExtra,
      ],
      ["null replacement", { ...clone(), toJSON: () => null }, null],
    ];
    const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = consoleMethods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    try {
      for (const [label, lookup, leaked] of swaps) {
        const handler = createResearchAssessmentLookupServiceHandler({
          producer: async () => lookup as ResearchAssessmentLookupResponse,
          serviceToken: SERVICE_TOKEN,
        });
        const response = await handler(request());
        expect(response.status, label).toBe(503);
        expectNoStore(response);
        const text = await response.text();
        expect(JSON.parse(text), label).toEqual({ error: "lookup_unavailable" });
        if (leaked) expect(text, label).not.toContain(leaked);
        expect(text, label).not.toContain(SERVICE_TOKEN);
      }
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("maps producer exceptions, invalid serialization and oversized responses to one safe generic 503", async () => {
    const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = consoleMethods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    try {
      const secret = "SECRET-LOOKUP-EXCEPTION-DETAIL";
      const thrown = createResearchAssessmentLookupServiceHandler({
        producer: async () => {
          throw new Error(secret);
        },
        serviceToken: SERVICE_TOKEN,
      });
      const thrownResponse = await thrown(request());
      expect(thrownResponse.status).toBe(503);
      expectNoStore(thrownResponse);
      const thrownText = await thrownResponse.text();
      expect(JSON.parse(thrownText)).toEqual({ error: "lookup_unavailable" });
      expect(thrownText).not.toContain(secret);
      expect(thrownText).not.toContain(SERVICE_TOKEN);

      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const circularHandler = createResearchAssessmentLookupServiceHandler({
        producer: async () => circular as unknown as ResearchAssessmentLookupResponse,
        serviceToken: SERVICE_TOKEN,
      });
      const circularResponse = await circularHandler(request());
      expect(circularResponse.status).toBe(503);
      expectNoStore(circularResponse);

      const hugeHandler = createResearchAssessmentLookupServiceHandler({
        producer: async () =>
          ({
            schemaVersion: RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
            tenantId: TENANT,
            runId: RUN_ID,
            siteId: SITE,
            profile: { id: PROFILE_ID, revision: PROFILE_REVISION, hash: PROFILE_HASH },
            assignments: [{ padding: "x".repeat(RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_RESPONSE_BYTES) }],
          }) as unknown as ResearchAssessmentLookupResponse,
        serviceToken: SERVICE_TOKEN,
      });
      const hugeResponse = await hugeHandler(request());
      expect(hugeResponse.status).toBe(503);
      expectNoStore(hugeResponse);
      const hugeText = await hugeResponse.text();
      expect(hugeText.length).toBeLessThan(1000);
      expect(JSON.parse(hugeText)).toEqual({ error: "lookup_unavailable" });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
