import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  localeEvidenceMatches,
  parseEditorialEvidenceSummary,
  summarizeEditorialEvidence,
} from "@/lib/editorial-evidence";

/**
 * Standalone tests for the per-locale evidence completeness helper. The producer samples are
 * the local byte-identical quality-wire export; no cross-service filesystem read happens here.
 */

const FIXTURE_DIR = new URL("./fixtures/quality-wire/", import.meta.url);

type Sample = {
  envelope: {
    evidence: unknown;
  };
};

function loadEvidence(filename: string): unknown {
  const sample = JSON.parse(readFileSync(new URL(filename, FIXTURE_DIR), "utf8")) as Sample;
  return structuredClone(sample.envelope.evidence);
}

type LocaleRecord = {
  status?: unknown;
  supported?: unknown;
  unassessed?: unknown;
  unsupported?: unknown;
  needs_input?: unknown;
  [key: string]: unknown;
};

type EvidenceRecord = {
  status?: unknown;
  supported?: unknown;
  unassessed?: unknown;
  unsupported?: unknown;
  needs_input?: unknown;
  locales?: Record<string, LocaleRecord>;
  [key: string]: unknown;
};

function cleanBilingual(): EvidenceRecord {
  return {
    status: "supported",
    supported: 4,
    unassessed: 0,
    unsupported: 0,
    needs_input: [],
    locales: {
      en: { status: "supported", supported: 2, unassessed: 0, unsupported: 0, needs_input: [] },
      "es-419": { status: "supported", supported: 2, unassessed: 0, unsupported: 0, needs_input: [] },
    },
  };
}

function cleanLegacySingle(): EvidenceRecord {
  return {
    status: "supported",
    supported: 2,
    unassessed: 0,
    unsupported: 0,
    needs_input: [],
  };
}

function mutated(mutate: (evidence: EvidenceRecord) => void): EvidenceRecord {
  const evidence = cleanBilingual();
  mutate(evidence);
  return evidence;
}

describe("evidence summary persistence shape", () => {
  it("keeps safe counts only, preserves explicit zeros, and orders requested locale keys", () => {
    const raw = {
      status: "partial",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
      needs_input: [{ quote: "SECRET_QUOTE", credential: "sk-secret" }],
      advisory: [{ text: "SECRET_ADVISORY" }],
      note: "SECRET_PRODUCER_STRING",
      locales: {
        "fr-FR": { status: "supported", supported: 9, unassessed: 0, unsupported: 0 },
        "es-419": { status: "partial", supported: 2, unassessed: 0, unsupported: 0, quote: "SECRET_LOCALE" },
        en: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
      },
    };
    const summary = summarizeEditorialEvidence(raw, ["es-419", "en"]);
    expect(summary).toEqual({
      aggregate: { supported: 4, unassessed: 0, unsupported: 0 },
      locales: [
        { locale: "es-419", supported: 2, unassessed: 0, unsupported: 0 },
        { locale: "en", supported: 2, unassessed: 0, unsupported: 0 },
      ],
    });
    const serialized = JSON.stringify(summary);
    for (const forbidden of ["fr-FR", "SECRET", "sk-secret", "partial", "status", "quote"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("leaves malformed or unknown counts absent while keeping explicit zeroes", () => {
    expect(summarizeEditorialEvidence(null, ["en"])).toEqual({ aggregate: {}, locales: [] });
    expect(summarizeEditorialEvidence("supported", ["en"])).toEqual({ aggregate: {}, locales: [] });

    const summary = summarizeEditorialEvidence(
      {
        status: 42,
        supported: "4",
        unassessed: 0,
        unsupported: -1,
        locales: {
          en: { supported: true, unassessed: 0, unsupported: 1.5 },
          "es-419": "not-an-object",
        },
      },
      ["en", "es-419"],
    );
    expect(summary).toEqual({
      aggregate: { unassessed: 0 },
      locales: [
        { locale: "en", unassessed: 0 },
        { locale: "es-419" },
      ],
    });
    expect(JSON.stringify(summary)).not.toContain("not-an-object");
  });

  it("parses persisted summaries defensively, dropping foreign locale keys, bad reason strings and raw fields", () => {
    expect(parseEditorialEvidenceSummary(null)).toBeNull();
    expect(parseEditorialEvidenceSummary(undefined)).toBeNull();
    expect(parseEditorialEvidenceSummary("")).toBeNull();
    expect(parseEditorialEvidenceSummary("{not json")).toBeNull();
    expect(parseEditorialEvidenceSummary("null")).toBeNull();
    expect(parseEditorialEvidenceSummary("[]")).toBeNull();

    const stored = JSON.stringify({
      aggregate: { supported: 2, unassessed: 0, unsupported: "0", quote: "SECRET_AGGREGATE" },
      locales: [
        { locale: "fr-FR", supported: 9, unassessed: 0, unsupported: 0 },
        { locale: "en-us", supported: 2, unassessed: 0, unsupported: 0, quote: "SECRET_LOCALE" },
        { locale: "en-us", supported: 99 },
        { locale: "EN-US", supported: 5 },
        { locale: "es-419", supported: 0 },
      ],
      assessmentReason: "producer_says_any_string",
      note: "SECRET_NOTE",
    });
    const parsed = parseEditorialEvidenceSummary(stored, ["en-US", "es-419"]);
    expect(parsed).toEqual({
      aggregate: { supported: 2, unassessed: 0 },
      locales: [
        { locale: "en-us", supported: 2, unassessed: 0, unsupported: 0 },
        { locale: "es-419", supported: 0 },
      ],
    });
    const serialized = JSON.stringify(parsed);
    for (const forbidden of ["SECRET", "fr-FR", "producer_says_any_string", "quote"]) {
      expect(serialized).not.toContain(forbidden);
    }

    const validReason = parseEditorialEvidenceSummary(
      JSON.stringify({ aggregate: { supported: 0, unassessed: 1 }, locales: [], assessmentReason: "evidence_partial" }),
      ["en"],
    );
    expect(validReason).toEqual({
      aggregate: { supported: 0, unassessed: 1 },
      locales: [],
      assessmentReason: "evidence_partial",
    });
  });
});

describe("localeEvidenceMatches", () => {
  it("accepts the producer verified samples in requested locale order", () => {
    expect(localeEvidenceMatches(loadEvidence("completed_verified_en.json"), ["en"])).toBe(true);
    expect(localeEvidenceMatches(loadEvidence("completed_verified_en_es_419.json"), ["en", "es-419"])).toBe(true);
    expect(localeEvidenceMatches(loadEvidence("completed_verified_en_es_419.json"), ["es-419", "en"])).toBe(true);
  });

  it("rejects the partial and empty-breakdown producer samples", () => {
    expect(localeEvidenceMatches(loadEvidence("completed_with_gaps_partial_en.json"), ["en"])).toBe(false);
    expect(localeEvidenceMatches(loadEvidence("held_needs_input.json"), ["en"])).toBe(false);
    expect(localeEvidenceMatches(loadEvidence("unsupported_claims_held_en.json"), ["en"])).toBe(false);
  });

  it("allows a missing locales breakdown only for a legacy single-locale request", () => {
    expect(localeEvidenceMatches(cleanLegacySingle(), ["en"])).toBe(true);
    expect(localeEvidenceMatches(cleanLegacySingle(), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(cleanLegacySingle(), ["en", "en"])).toBe(false);
    expect(localeEvidenceMatches(cleanLegacySingle(), [])).toBe(false);

    const legacyWithNeedsInput = cleanLegacySingle();
    legacyWithNeedsInput.needs_input = [{ locale: "en", assertion: "needs a source" }];
    expect(localeEvidenceMatches(legacyWithNeedsInput, ["en"])).toBe(false);

    const legacyMalformedNeedsInput = cleanLegacySingle();
    legacyMalformedNeedsInput.needs_input = null;
    expect(localeEvidenceMatches(legacyMalformedNeedsInput, ["en"])).toBe(false);
  });

  it("requires a unique, nonempty, normalized requested locale set", () => {
    const evidence = cleanBilingual();
    expect(localeEvidenceMatches(evidence, [])).toBe(false);
    expect(localeEvidenceMatches(evidence, [""])).toBe(false);
    expect(localeEvidenceMatches(evidence, [" en"])).toBe(false);
    expect(localeEvidenceMatches(evidence, ["EN"])).toBe(false);
    expect(localeEvidenceMatches(evidence, ["en", "en"])).toBe(false);
    expect(localeEvidenceMatches(evidence, ["en", "EN"])).toBe(false);
    expect(localeEvidenceMatches(evidence, ["en", " en"])).toBe(false);
    expect(localeEvidenceMatches(evidence, [1 as unknown as string])).toBe(false);
    expect(localeEvidenceMatches(evidence, null as unknown as readonly string[])).toBe(false);
  });

  it("requires a plain locales object with exactly the requested canonical keys", () => {
    expect(localeEvidenceMatches(mutated((e) => { e.locales = undefined; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales = null as unknown as Record<string, LocaleRecord>; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales = [] as unknown as Record<string, LocaleRecord>; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { delete e.locales!["es-419"]; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales = { ...e.locales, extra: { status: "supported", supported: 1, unassessed: 0, unsupported: 0 } }; e.supported = 5; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => {
      delete e.locales!["es-419"];
      e.locales!["es-ES"] = { status: "supported", supported: 2, unassessed: 0, unsupported: 0 };
    }), ["en", "es-419"])).toBe(false);

    const single: EvidenceRecord = {
      status: "supported",
      supported: 2,
      unassessed: 0,
      unsupported: 0,
      locales: { EN: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 } },
    };
    expect(localeEvidenceMatches(single, ["en"])).toBe(false);
    const padded: EvidenceRecord = {
      status: "supported",
      supported: 2,
      unassessed: 0,
      unsupported: 0,
      locales: { " en": { status: "supported", supported: 2, unassessed: 0, unsupported: 0 } },
    };
    expect(localeEvidenceMatches(padded, ["en"])).toBe(false);
  });

  it("rejects duplicate normalized locale aliases", () => {
    const duplicated: EvidenceRecord = {
      status: "supported",
      supported: 4,
      unassessed: 0,
      unsupported: 0,
      locales: {
        en: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
        EN: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
      },
    };
    expect(localeEvidenceMatches(duplicated, ["en"])).toBe(false);
    expect(localeEvidenceMatches(duplicated, ["en", "EN"])).toBe(false);
  });

  it("requires each locale to be supported with explicit positive safe counts and zero gaps", () => {
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.status = "partial"; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.status = "supported "; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en = "supported" as unknown as LocaleRecord; }), ["en", "es-419"])).toBe(false);

    for (const supported of [0, -1, 1.5, "2", undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      const evidence = mutated((e) => {
        e.locales!.en!.supported = supported;
        e.supported = typeof supported === "number" && Number.isFinite(supported) ? supported + 2 : 4;
      });
      expect(localeEvidenceMatches(evidence, ["en", "es-419"])).toBe(false);
    }

    expect(localeEvidenceMatches(mutated((e) => {
      e.locales!.en!.unassessed = 1;
      e.unassessed = 1;
      e.supported = 3;
    }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.unassessed = "0"; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.unsupported = 1; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.unsupported = "0"; }), ["en", "es-419"])).toBe(false);
  });

  it("rejects nonempty or malformed needs_input on locales or aggregate", () => {
    expect(localeEvidenceMatches(mutated((e) => { e.needs_input = [{ locale: "en" }]; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.needs_input = null; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.needs_input = "none"; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.needs_input = [{ locale: "en" }]; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.needs_input = null; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.locales!.en!.needs_input = {}; }), ["en", "es-419"])).toBe(false);

    expect(localeEvidenceMatches(mutated((e) => { delete e.needs_input; }), ["en", "es-419"])).toBe(true);
    expect(localeEvidenceMatches(mutated((e) => { delete e.locales!.en!.needs_input; }), ["en", "es-419"])).toBe(true);
  });

  it("requires safe summed locale counts to agree exactly with the aggregate", () => {
    expect(localeEvidenceMatches(mutated((e) => { e.supported = 3; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.supported = 5; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.unassessed = 1; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.unsupported = 1; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.supported = "4"; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.supported = 4.5; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { e.unassessed = "0"; }), ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches(mutated((e) => { delete e.supported; }), ["en", "es-419"])).toBe(false);

    const overflow: EvidenceRecord = {
      status: "supported",
      supported: Number.MAX_SAFE_INTEGER,
      unassessed: 0,
      unsupported: 0,
      locales: {
        en: { status: "supported", supported: Number.MAX_SAFE_INTEGER, unassessed: 0, unsupported: 0 },
        "es-419": { status: "supported", supported: Number.MAX_SAFE_INTEGER, unassessed: 0, unsupported: 0 },
      },
    };
    expect(localeEvidenceMatches(overflow, ["en", "es-419"])).toBe(false);
    expect(localeEvidenceMatches({
      status: "supported",
      supported: Number.MAX_SAFE_INTEGER,
      unassessed: 0,
      unsupported: 0,
      locales: { en: { status: "supported", supported: Number.MAX_SAFE_INTEGER, unassessed: 0, unsupported: 0 } },
    }, ["en"])).toBe(true);
  });

  it("rejects non-object evidence and non-plain evidence containers", () => {
    expect(localeEvidenceMatches(null, ["en"])).toBe(false);
    expect(localeEvidenceMatches([], ["en"])).toBe(false);
    expect(localeEvidenceMatches("supported", ["en"])).toBe(false);
    expect(localeEvidenceMatches(new Date(), ["en"])).toBe(false);
  });
});
