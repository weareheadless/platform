import { afterEach, describe, expect, it } from "vitest";

import { HttpEditorialClient, deriveAssessment, type EnvelopeEvidence } from "@/lib/editorial-client";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

/**
 * Editorial assessment as a regression contract.
 *
 * Every body is served by the local 127.0.0.1 HTTP stub and parsed by the real
 * HttpEditorialClient. A verified result requires all the proof together: completed outcome,
 * explicit supported status, positive supported count, explicit zero unassessed and unsupported
 * counts (all safe non-negative integers), and every artifact verified. Missing, malformed,
 * contradictory, partial or gap evidence stays unassessed; held keeps precedence; drafts remain
 * readable.
 */

const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

const POST_ID = "post_q1a_fixture";
const VALID_EVIDENCE = { status: "supported", supported: 3, unassessed: 0, unsupported: 0 };

type DesiredAssessment = "verified" | "unassessed" | "held" | null;

type Scenario = {
  id: string;
  label: string;
  locales?: string[];
  generation: Record<string, unknown>;
  post?: Record<string, unknown>;
  desired: {
    state: "settled" | "held";
    assessment: DesiredAssessment;
    /** Undefined means no exact assertion; null means no evidence object on the result. */
    evidence?: Record<string, unknown> | null;
  };
};

function artifact(overrides: Record<string, unknown> = {}) {
  return {
    locale: "en",
    deliverable: "article",
    role: "original",
    parentRevision: "",
    hash: "sha256:q1a-artifact-en",
    status: "verified",
    revision: 1,
    document: {
      schemaVersion: "deliverable/1",
      kind: "article",
      locale: "en",
      title: "Fixture title",
      body_markdown: "Fixture body",
    },
    ...overrides,
  };
}

function generation(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "generation/1",
    requestId: POST_ID,
    tenant: "fixture-editorial",
    state: "ready",
    outcome: "completed",
    artifactsAvailable: true,
    artifacts: [artifact()],
    evidence: VALID_EVIDENCE,
    evidenceSource: null,
    delivery: { state: "not_requested" },
    error: "",
    nextActions: ["publish", "cancel"],
    ...overrides,
  };
}

const SCENARIOS: Scenario[] = [
  {
    id: "true-control",
    label: "completed supported proof with every artifact verified",
    generation: generation(),
    desired: { state: "settled", assessment: "verified", evidence: VALID_EVIDENCE },
  },
  {
    id: "missing-supported-counts",
    label: "supported status without counts",
    generation: generation({ evidence: { status: "supported" } }),
    desired: { state: "settled", assessment: "unassessed", evidence: { status: "supported" } },
  },
  {
    id: "missing-partial-counts",
    label: "partial status without counts",
    generation: generation({ evidence: { status: "partial" } }),
    desired: { state: "settled", assessment: "unassessed", evidence: { status: "partial" } },
  },
  {
    id: "missing-supported-count",
    label: "explicit zeros but no supported count",
    generation: generation({ evidence: { status: "supported", unassessed: 0, unsupported: 0 } }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "missing-unassessed-count",
    label: "supported count but no explicit unassessed count",
    generation: generation({ evidence: { status: "supported", supported: 3, unsupported: 0 } }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", supported: 3, unsupported: 0 },
    },
  },
  {
    id: "missing-unsupported-count",
    label: "supported count but no explicit unsupported count",
    generation: generation({ evidence: { status: "supported", supported: 3, unassessed: 0 } }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", supported: 3, unassessed: 0 },
    },
  },
  {
    id: "zero-supported",
    label: "supported status with zero supported claims",
    generation: generation({ evidence: { status: "supported", supported: 0, unassessed: 0, unsupported: 0 } }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", supported: 0, unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "partial-proof",
    label: "partial evidence even with explicit zero unassessed",
    generation: generation({ evidence: { status: "partial", supported: 2, unassessed: 0, unsupported: 0 } }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "unsupported-status",
    label: "unsupported evidence status",
    generation: generation({ evidence: { status: "unsupported", supported: 0, unassessed: 0, unsupported: 2 } }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "gap-unassessed",
    label: "completed_with_gaps with an unassessed claim",
    generation: generation({
      outcome: "completed_with_gaps",
      evidence: { status: "partial", supported: 2, unassessed: 1, unsupported: 0 },
    }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "gap-unsupported",
    label: "completed_with_gaps with unsupported claims and zero unassessed",
    generation: generation({
      outcome: "completed_with_gaps",
      evidence: { status: "partial", supported: 2, unassessed: 0, unsupported: 1 },
    }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "gap-outcome-supported-status",
    label: "completed_with_gaps even when evidence looks supported",
    generation: generation({ outcome: "completed_with_gaps", evidence: VALID_EVIDENCE }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "missing-outcome",
    label: "supported evidence with no completed outcome",
    generation: generation({ outcome: null }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "contradictory-unassessed",
    label: "supported status with one unassessed claim",
    generation: generation({ evidence: { status: "supported", supported: 3, unassessed: 1, unsupported: 0 } }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "contradictory-unsupported",
    label: "supported status with one unsupported claim",
    generation: generation({ evidence: { status: "supported", supported: 3, unassessed: 0, unsupported: 1 } }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "not-all-artifacts-verified",
    label: "one draft artifact beside a verified one",
    locales: ["en", "es"],
    generation: generation({
      artifacts: [
        artifact(),
        artifact({
          locale: "es",
          status: "draft",
          hash: "sha256:q1a-artifact-es",
          document: {
            schemaVersion: "deliverable/1",
            kind: "article",
            locale: "es",
            title: "Fixture title",
            body_markdown: "Fixture body",
          },
        }),
      ],
    }),
    desired: { state: "settled", assessment: "unassessed" },
  },
  {
    id: "all-artifacts-verified",
    label: "two verified artifacts with the true control evidence",
    locales: ["en", "es"],
    generation: generation({
      artifacts: [
        artifact(),
        artifact({
          locale: "es",
          hash: "sha256:q1a-artifact-es",
          document: {
            schemaVersion: "deliverable/1",
            kind: "article",
            locale: "es",
            title: "Fixture title",
            body_markdown: "Fixture body",
          },
        }),
      ],
      evidence: {
        status: "supported",
        supported: 3,
        unassessed: 0,
        unsupported: 0,
        needs_input: [],
        locales: {
          en: { status: "supported", supported: 2, unassessed: 0, unsupported: 0, needs_input: [] },
          es: { status: "supported", supported: 1, unassessed: 0, unsupported: 0, needs_input: [] },
        },
      },
    }),
    desired: { state: "settled", assessment: "verified" },
  },
  {
    id: "malformed-count-string",
    label: "supported count is a string",
    generation: generation({
      evidence: { status: "supported", supported: "3", unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-count-float",
    label: "supported count is not an integer",
    generation: generation({
      evidence: { status: "supported", supported: 1.5, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-count-negative",
    label: "supported count is negative",
    generation: generation({
      evidence: { status: "supported", supported: -1, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-count-null",
    label: "supported count is null",
    generation: generation({
      evidence: { status: "supported", supported: null, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-count-boolean",
    label: "supported count is a boolean",
    generation: generation({
      evidence: { status: "supported", supported: true, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-count-unsafe",
    label: "supported count exceeds the safe integer range",
    generation: generation({
      evidence: { status: "supported", supported: 9007199254740992, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { status: "supported", unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "malformed-evidence-array",
    label: "evidence is an array",
    generation: generation({ evidence: [] }),
    desired: { state: "settled", assessment: "unassessed", evidence: null },
  },
  {
    id: "malformed-evidence-string",
    label: "evidence is a string",
    generation: generation({ evidence: "supported" }),
    desired: { state: "settled", assessment: "unassessed", evidence: null },
  },
  {
    id: "malformed-evidence-null",
    label: "evidence is null",
    generation: generation({ evidence: null }),
    desired: { state: "settled", assessment: "unassessed", evidence: null },
  },
  {
    id: "malformed-status",
    label: "status is not a string",
    generation: generation({
      evidence: { status: 42, supported: 3, unassessed: 0, unsupported: 0 },
    }),
    desired: {
      state: "settled",
      assessment: "unassessed",
      evidence: { supported: 3, unassessed: 0, unsupported: 0 },
    },
  },
  {
    id: "held-state",
    label: "generation state held with a typed refusal",
    generation: generation({
      state: "held",
      outcome: "held",
      artifactsAvailable: false,
      artifacts: [],
      evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
      error: "held by the editor",
    }),
    post: {
      id: POST_ID,
      state: "held",
      refusal: {
        decision: "refuse",
        reason: "no_thesis",
        rationale: "It summarises its sources.",
        stage: "commission/en",
      },
    },
    desired: { state: "held", assessment: null },
  },
  {
    id: "held-artifact-precedence",
    label: "held artifact wins over contradictory evidence",
    generation: generation({
      artifacts: [artifact({ status: "held" })],
      evidence: { status: "supported" },
      outcome: "completed_with_gaps",
    }),
    desired: { state: "settled", assessment: "held" },
  },
];

type Observed = {
  state: string;
  assessment: DesiredAssessment;
  evidence: Record<string, unknown> | null;
  outputs: { locale: string; title: string; body: string }[];
  code: string | null;
  detail: string | null;
};

async function runScenario(scenario: Scenario): Promise<Observed> {
  const stub = await startStub((request): StubReply => {
    if (request.method === "GET" && request.pathname === `/v1/generations/${POST_ID}`) {
      return { status: 200, json: scenario.generation };
    }
    if (request.method === "GET" && request.pathname === `/v1/posts/${encodeURIComponent(POST_ID)}`) {
      return { status: 200, json: scenario.post ?? { id: POST_ID, state: "held" } };
    }
    return { status: 404, json: { error: `unexpected stub request ${request.method} ${request.pathname}` } };
  });
  other.push(stub);

  const client = new HttpEditorialClient({
    settings: async () => ({ baseUrl: stub.url, token: "offline-regression-token" }),
    timeoutMs: 1_000,
  });
  const result = await client.observe({
    generationKey: "q1a-offline-key",
    postId: POST_ID,
    contentKind: "article",
    locales: scenario.locales ?? ["en"],
    tenant: "fixture-editorial",
  });

  if (result.state === "settled") {
    return {
      state: result.state,
      assessment: result.assessment,
      evidence: (result.evidence ?? null) as Record<string, unknown> | null,
      outputs: result.outputs.map((output) => ({ locale: output.locale, title: output.title, body: output.body })),
      code: result.code ?? null,
      detail: result.detail ?? null,
    };
  }
  if (result.state === "held") {
    return {
      state: result.state,
      assessment: null,
      evidence: null,
      outputs: [],
      code: result.code ?? null,
      detail: result.detail ?? null,
    };
  }
  return {
    state: result.state,
    assessment: null,
    evidence: null,
    outputs: [],
    code: result.code ?? null,
    detail: result.detail ?? null,
  };
}

describe("editorial assessment regression", () => {
  it.each(SCENARIOS)("$id: $label", async (scenario) => {
    const observed = await runScenario(scenario);
    expect(observed.state, `${scenario.id} state`).toBe(scenario.desired.state);
    expect(observed.assessment, `${scenario.id} assessment`).toBe(scenario.desired.assessment);
    if (scenario.desired.evidence !== undefined) {
      expect(observed.evidence, `${scenario.id} evidence`).toEqual(scenario.desired.evidence);
    }
    if (scenario.desired.state === "settled") {
      // Assessment changes must not hide the draft text the Jobs screen reads.
      expect(observed.outputs.length, `${scenario.id} readable draft`).toBeGreaterThan(0);
      expect(observed.outputs.every((output) => output.title === "Fixture title" && output.body === "Fixture body")).toBe(true);
    }
  });

  it("rejects malformed JavaScript counts and held outcomes directly", () => {
    const malformed: unknown[] = [
      1.5,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      "3",
      null,
      true,
    ];
    for (const supported of malformed) {
      const evidence = { status: "supported", supported, unassessed: 0, unsupported: 0 } as unknown as EnvelopeEvidence;
      expect(deriveAssessment(["verified"], evidence, "completed"), `supported=${String(supported)}`).toBe("unassessed");
    }
    expect(deriveAssessment(["verified"], { status: "supported" }, "completed")).toBe("unassessed");
    expect(deriveAssessment(["verified"], undefined, "completed")).toBe("unassessed");
    expect(deriveAssessment([], VALID_EVIDENCE, "completed")).toBe("unassessed");
    expect(deriveAssessment(["verified"], { ...VALID_EVIDENCE, unassessed: 1 }, "completed")).toBe("unassessed");
    expect(deriveAssessment(["verified"], { ...VALID_EVIDENCE, unsupported: 1 }, "completed")).toBe("unassessed");
    expect(deriveAssessment(["verified"], VALID_EVIDENCE, "completed_with_gaps")).toBe("unassessed");
    expect(deriveAssessment(["verified"], VALID_EVIDENCE, null)).toBe("unassessed");
    expect(deriveAssessment(["verified"], VALID_EVIDENCE, "completed", false)).toBe("unassessed");
    expect(deriveAssessment(["verified", "verified"], VALID_EVIDENCE, "completed")).toBe("verified");
    expect(deriveAssessment(["held"], { status: "supported" }, "completed")).toBe("held");
    expect(deriveAssessment(["verified"], undefined, "held")).toBe("held");
  });
});
