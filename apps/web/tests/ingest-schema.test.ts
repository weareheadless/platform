import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  contentHashOf,
  semanticItemHash,
  sha256Hex,
  withoutTransportUrls,
} from "@/lib/ingest/canonical";
import {
  buildReplaceState,
  evaluateMediaEntry,
  IngestLimitError,
  IngestValidationError,
  isCoverEligible,
  mergePatchState,
  parseBatchEnvelope,
  parseItem,
  parseReconcileItem,
  sourcePageProblem,
  usageProvenanceProblem,
} from "@/lib/ingest/schema";
import { baseFacts, baseItem, constructionEntry, envelope, mediaEntry } from "./fixtures/ingest-fixtures";

const SOURCE = { source: "srv-content-platform", mediaAllowHosts: ["static.casamigo.net"] };
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("ingest canonical JSON and hashes", () => {
  it("sorts object keys, keeps array order and rejects non-finite numbers", () => {
    expect(canonicalJson({ b: 1, a: [3, { z: null, y: true }] })).toBe('{"a":[3,{"y":true,"z":null}],"b":1}');
    expect(canonicalJson(-0)).toBe("0");
    expect(() => canonicalJson(Number.NaN)).toThrow();
  });

  it("excludes only transport URLs from the item semantic hash", async () => {
    const first = await semanticItemHash({ externalId: "x", revision: 1, media: [mediaEntry(HASH_A)] });
    const changedUrl = await semanticItemHash({
      externalId: "x",
      revision: 1,
      media: [{ ...mediaEntry(HASH_A), url: "https://static.casamigo.net/other.webp" }],
    });
    const changedCategory = await semanticItemHash({
      externalId: "x",
      revision: 1,
      media: [{ ...mediaEntry(HASH_A), category: "interior" }],
    });
    expect(first).toBe(changedUrl);
    expect(first).not.toBe(changedCategory);
    // Direct-upload references use sha256 and remain in the hash.
    const direct = await semanticItemHash({ externalId: "x", revision: 1, media: [{ ...mediaEntry(HASH_A), url: null }] });
    expect(direct).toBe(first);
    expect(withoutTransportUrls({ media: [{ url: "x", keep: 1 }] })).toEqual({ media: [{ keep: 1 }] });
  });

  it("hashes merged content state independently of the declared patch", async () => {
    const state = { facts: { from: 1 }, media: [{ url: "https://x.test/a", sha256: HASH_A }] };
    const same = { facts: { from: 1 }, media: [{ url: "https://x.test/other", sha256: HASH_A }] };
    expect(await contentHashOf(state)).toBe(await contentHashOf(same));
  });

  it("includes sourced facts in the semantic hash by value, order and currency", async () => {
    const base = {
      externalId: "x",
      revision: 1,
      facts: {
        amenities: ["pool", "gym"],
        priceHistory: [{ date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" }],
        pricePerSqm: { currency: "USD", indicative: true, values: { "1 bedroom": 2400 } },
      },
    };
    const hash = await semanticItemHash(base);
    expect(await semanticItemHash({ ...base, facts: { ...base.facts, amenities: ["gym", "pool"] } })).not.toBe(hash);
    expect(
      await semanticItemHash({
        ...base,
        facts: { ...base.facts, priceHistory: [{ ...base.facts.priceHistory[0], priceMax: 260000 }] },
      }),
    ).not.toBe(hash);
    expect(
      await semanticItemHash({
        ...base,
        facts: { ...base.facts, priceHistory: [{ ...base.facts.priceHistory[0], currency: "MXN" }] },
      }),
    ).not.toBe(hash);
    expect(await semanticItemHash({ ...base, facts: { ...base.facts, pricePerSqm: null } })).not.toBe(hash);
    const { priceHistory: _omitted, ...withoutPriceHistory } = base.facts;
    expect(await semanticItemHash({ ...base, facts: withoutPriceHistory })).not.toBe(
      await semanticItemHash({ ...base, facts: { ...base.facts, priceHistory: null } }),
    );
  });

  it("includes source confidence, sales progress and price position in the semantic hash", async () => {
    const base = {
      externalId: "x",
      revision: 1,
      facts: {
        confidence: {
          level: "high",
          reasons: ["two sheets agree", "dated sheet"],
          reasonsEs: ["dos hojas coinciden", "hoja fechada"],
          sourcesNewest: "2026-12-15T18:00:00Z",
        },
        salesProgress: {
          soldShare: 0.5,
          unitsPrinted: 42,
          sold: 21,
          asOf: "2026-12-15",
          stale: false,
          change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
          changeNullReason: null,
        },
        pricePosition: {
          types: {
            "1_bed": {
              value: 2400,
              currency: "USD",
              statedValue: 2400,
              statedCurrency: "USD",
              rateAsOf: "2026-12-15",
              townMedian: 2100,
              ratio: 1.143,
              cohortSize: 18,
              indicative: true,
            },
          },
        },
      },
    };
    const hash = await semanticItemHash(base);
    expect(
      await semanticItemHash({ ...base, facts: { ...base.facts, confidence: { ...base.facts.confidence, reasons: ["dated sheet", "two sheets agree"] } } }),
    ).not.toBe(hash);
    expect(
      await semanticItemHash({ ...base, facts: { ...base.facts, salesProgress: { ...base.facts.salesProgress, sold: 20 } } }),
    ).not.toBe(hash);
    expect(
      await semanticItemHash({ ...base, facts: { ...base.facts, salesProgress: { ...base.facts.salesProgress, change: null } } }),
    ).not.toBe(hash);
    expect(
      await semanticItemHash({ ...base, facts: { ...base.facts, pricePosition: { types: { ...base.facts.pricePosition.types, "1_bed": { ...base.facts.pricePosition.types["1_bed"], ratio: 1.2 } } } } }),
    ).not.toBe(hash);
    expect(await semanticItemHash({ ...base, facts: { ...base.facts, pricePosition: null } })).not.toBe(hash);
  });
});

describe("ingest wire validation", () => {
  it("parses the batch envelope and enforces mode limits", () => {
    const parsed = parseBatchEnvelope(envelope("replace", [baseItem()]));
    expect(parsed).toMatchObject({ apiVersion: 1, mode: "replace", dryRun: false });
    expect(() => parseBatchEnvelope({ ...envelope("replace", [baseItem()]), unknown: true })).toThrow(IngestValidationError);
    expect(() => parseBatchEnvelope(envelope("replace", Array.from({ length: 51 }, () => baseItem())))).toThrow(IngestLimitError);
    expect(() => parseBatchEnvelope(envelope("backfill", Array.from({ length: 201 }, () => baseItem())))).toThrow(IngestLimitError);
    expect(() => parseBatchEnvelope(envelope("reconcile", Array.from({ length: 2001 }, () => ({ externalId: "x", revision: 1, semanticHash: HASH_A }))))).toThrow(IngestLimitError);
    expect(() =>
      parseBatchEnvelope(
        envelope("replace", [
          {
            ...baseItem(),
            media: Array.from({ length: 101 }, () => mediaEntry(HASH_A)),
          },
        ]),
      ),
    ).toThrow(IngestLimitError);
    expect(() => parseBatchEnvelope(envelope("replace", [{ ...baseItem(), unknownItem: 1 }]))).not.toThrow();
  });

  it("rejects listing-level reserved/sold and coordinate/precision inconsistencies", () => {
    expect(() => buildReplaceState(parseItem(baseItem({ facts: baseFacts({ availability: "reserved" }) }), "replace"))).toThrow(/invalid_listing_availability/);
    expect(() => buildReplaceState(parseItem(baseItem({ facts: baseFacts({ locationPrecision: "none" }) }), "replace"))).toThrow(/coordinates_with_none_precision/);
    expect(() => buildReplaceState(parseItem(baseItem({ facts: baseFacts({ locationPrecision: "exact", lat: null, lng: null }) }), "replace"))).toThrow(/exact_precision_without_coordinates/);
    expect(() => buildReplaceState(parseItem(baseItem({ facts: baseFacts({ locationPrecision: null }) }), "replace"))).toThrow(/lat_without_location_precision/);
    expect(buildReplaceState(parseItem(baseItem({ facts: baseFacts({ lat: null, lng: null, locationPrecision: "none" }) }), "replace")).facts.locationPrecision).toBe("none");
    expect(() => buildReplaceState(parseItem(baseItem({ facts: baseFacts({ developer: "" }) }), "replace"))).toThrow(/invalid_facts/);
  });

  it("applies patch absent-vs-null semantics and replace clearing", () => {
    const replaced = buildReplaceState(
      parseItem(baseItem({ copy: { en: { title: "Jade", summary: null, brief: null, notices: null }, es: { title: "Jade", summary: null, brief: null, notices: null } } }), "replace"),
    );
    expect(replaced.copy.en?.summary).toBeNull();
    const patch = parseItem(
      { externalId: "jade", revision: 2, facts: { price: { to: null } }, copy: { en: { summary: "New" } } },
      "patch",
    );
    const merged = mergePatchState(replaced, patch);
    expect(merged.facts.price.from).toBe(250000);
    expect(merged.facts.price.to).toBeNull();
    expect(merged.copy.en).toMatchObject({ title: "Jade", summary: "New" });
    expect(merged.copy.es?.summary).toBeNull();
    const clearFacts = mergePatchState(merged, parseItem({ externalId: "jade", revision: 3, facts: null }, "patch"));
    expect(clearFacts.facts.developer).toBeNull();
  });

  it("validates sourced listing facts and their patch semantics", () => {
    const validFacts = baseFacts({
      amenities: [" pool ", "gym"],
      priceHistory: [
        { date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" },
        { date: "2026-04-24", price: 4200000, priceMax: 4600000, currency: "MXN" },
        { date: "2026-05-01", price: 250000, priceMax: 280000, currency: "USD" },
      ],
      pricePerSqm: { currency: "USD", indicative: true, values: { "1 bedroom": 2400 } },
    });
    const state = buildReplaceState(parseItem(baseItem({ facts: validFacts }), "replace"));
    expect(state.facts.amenities).toEqual(["pool", "gym"]);
    expect(state.facts.priceHistory).toEqual(validFacts.priceHistory);
    expect(state.facts.pricePerSqm).toEqual(validFacts.pricePerSqm);

    // Amenities accept any trimmed non-empty string (snake_case is only a SHOULD).
    expect(buildReplaceState(parseItem(baseItem({ facts: baseFacts({ amenities: ["Rooftop Terrace"] }) }), "replace")).facts.amenities).toEqual([
      "Rooftop Terrace",
    ]);
    expect(buildReplaceState(parseItem(baseItem({ facts: baseFacts({ pricePerSqm: null }) }), "replace")).facts.pricePerSqm).toBeNull();

    for (const bad of [
      { amenities: Array.from({ length: 51 }, (_, i) => `a${i}`) },
      { amenities: ["  "] },
      { amenities: ["x".repeat(101)] },
      { amenities: [1] },
      { amenities: "pool" },
      { pois: [] },
      { nearbyPois: [] },
      { priceHistory: [{ date: "2026-05-01", price: 1, priceMax: null, currency: "USD" }, { date: "2026-04-24", price: 1, priceMax: null, currency: "USD" }] },
      {
        priceHistory: [
          { date: "2026-04-24", price: 1, priceMax: null, currency: "USD" },
          { date: "2026-04-24", price: 2, priceMax: null, currency: "USD" },
        ],
      },
      { priceHistory: [{ date: "2026-04-24", price: 10, priceMax: 9, currency: "USD" }] },
      { priceHistory: [{ date: "2026-04-24T00:00:00Z", price: 10, priceMax: null, currency: "USD" }] },
      { priceHistory: [{ date: "2026-04-24", price: -1, priceMax: null, currency: "USD" }] },
      { priceHistory: [{ date: "2026-04-24", price: 10, priceMax: null, currency: "GBP" }] },
      { priceHistory: Array.from({ length: 201 }, () => ({ date: "2026-04-24", price: 1, priceMax: null, currency: "USD" })) },
      { pricePerSqm: { currency: "GBP", indicative: null, values: { a: 1 } } },
      { pricePerSqm: { currency: "USD", indicative: "yes", values: { a: 1 } } },
      { pricePerSqm: { currency: "USD", indicative: null, values: {} } },
      { pricePerSqm: { currency: "USD", indicative: null, values: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`u${i}`, 1])) } },
      { pricePerSqm: { currency: "USD", indicative: null, values: { a: 0 } } },
    ]) {
      expect(() => parseItem(baseItem({ facts: baseFacts(bad) }), "replace"), JSON.stringify(bad)).toThrow(/invalid_facts/);
    }

    const patched = mergePatchState(
      state,
      parseItem(
        {
          externalId: "jade",
          revision: 2,
          facts: { amenities: ["gym"], pricePerSqm: null },
        },
        "patch",
      ),
    );
    expect(patched.facts.amenities).toEqual(["gym"]);
    expect(patched.facts.priceHistory).toEqual(validFacts.priceHistory);
    expect(patched.facts.pricePerSqm).toBeNull();
    const omitted = mergePatchState(patched, parseItem({ externalId: "jade", revision: 3, facts: { developer: "Other" } }, "patch"));
    expect(omitted.facts.amenities).toEqual(["gym"]);
    expect(omitted.facts.pricePerSqm).toBeNull();
  });

  it("validates source confidence, sales progress and price position facts and their patch semantics", () => {
    const confidence = {
      level: "high",
      reasons: ["two sheets agree", "dated sheet"],
      reasonsEs: ["dos hojas coinciden", "hoja fechada"],
      sourcesNewest: "2026-12-15T18:00:00Z",
    };
    const salesProgress = {
      soldShare: 0.5,
      unitsPrinted: 42,
      sold: 21,
      asOf: "2026-12-15",
      stale: true,
      change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
      changeNullReason: null,
    };
    const pricePosition = {
      types: {
        "1_bed": {
          value: 2400,
          currency: "USD",
          statedValue: 2400,
          statedCurrency: "USD",
          rateAsOf: "2026-12-15",
          townMedian: 2100,
          ratio: 1.143,
          cohortSize: 18,
          indicative: true,
        },
        studio: {
          value: 2000,
          currency: "MXN",
          statedValue: null,
          statedCurrency: null,
          rateAsOf: null,
          townMedian: 1800,
          ratio: 1.1,
          cohortSize: 5,
          indicative: false,
        },
      },
    };
    const validFacts = baseFacts({ confidence, salesProgress, pricePosition });
    const state = buildReplaceState(parseItem(baseItem({ facts: validFacts }), "replace"));
    expect(state.facts.confidence).toEqual(confidence);
    expect(state.facts.salesProgress).toEqual(salesProgress);
    expect(state.facts.pricePosition).toEqual(pricePosition);
    // Omitted optional fields normalize to defaults/null; null facts clear.
    const minimal = buildReplaceState(
      parseItem(
        baseItem({
          facts: baseFacts({
            confidence: { level: "low", reasons: [], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" },
            salesProgress: {
              soldShare: 0,
              unitsPrinted: 0,
              sold: 0,
              asOf: "2026-12-15",
              change: null,
              changeNullReason: "no prior sheet",
            },
            pricePosition: { types: { studio: { value: 1, currency: "CAD", townMedian: 2, ratio: 0.5, cohortSize: 5, indicative: false } } },
          }),
        }),
        "replace",
      ),
    );
    expect(minimal.facts.salesProgress).toMatchObject({ stale: false, change: null, changeNullReason: "no prior sheet" });
    expect(minimal.facts.pricePosition?.types.studio).toEqual({
      value: 1,
      currency: "CAD",
      statedValue: null,
      statedCurrency: null,
      rateAsOf: null,
      townMedian: 2,
      ratio: 0.5,
      cohortSize: 5,
      indicative: false,
    });
    const nulled = buildReplaceState(
      parseItem(baseItem({ facts: baseFacts({ confidence: null, salesProgress: null, pricePosition: null }) }), "replace"),
    );
    expect(nulled.facts.confidence).toBeNull();
    expect(nulled.facts.salesProgress).toBeNull();
    expect(nulled.facts.pricePosition).toBeNull();

    for (const bad of [
      { confidence: { level: "very", reasons: [], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: "none", reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: Array.from({ length: 11 }, () => "r"), reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: ["  "], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: ["x".repeat(301)], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: [], reasonsEs: [1], sourcesNewest: "2026-12-15T18:00:00Z" } },
      { confidence: { level: "high", reasons: [], reasonsEs: [], sourcesNewest: "2026-12-15" } },
      { confidence: { level: "high", reasons: [], reasonsEs: [], sourcesNewest: "2026-12-15T18:00:00+02:00" } },
      { confidence: { ...confidence, extra: 1 } },
      { salesProgress: { ...salesProgress, soldShare: 1.1 } },
      { salesProgress: { ...salesProgress, soldShare: -0.1 } },
      { salesProgress: { ...salesProgress, unitsPrinted: 1.5 } },
      { salesProgress: { ...salesProgress, unitsPrinted: -1 } },
      { salesProgress: { ...salesProgress, sold: 43 } },
      { salesProgress: { ...salesProgress, sold: -1 } },
      { salesProgress: { ...salesProgress, sold: 1.5 } },
      { salesProgress: { ...salesProgress, asOf: "2026-12-15T00:00:00Z" } },
      { salesProgress: { ...salesProgress, stale: "no" } },
      { salesProgress: { soldShare: 0.5, unitsPrinted: 42, sold: 21, asOf: "2026-12-15" } },
      { salesProgress: { ...salesProgress, change: { ...salesProgress.change, fromShare: 2 } } },
      { salesProgress: { ...salesProgress, change: { ...salesProgress.change, soldDelta: 1.5 } } },
      { salesProgress: { ...salesProgress, change: { ...salesProgress.change, shareDeltaPts: "1" } } },
      { salesProgress: { ...salesProgress, change: { ...salesProgress.change, months: 0 } } },
      { salesProgress: { ...salesProgress, change: { ...salesProgress.change, months: -1 } } },
      { salesProgress: { ...salesProgress, changeNullReason: "  " } },
      { salesProgress: { ...salesProgress, changeNullReason: "x".repeat(301) } },
      { salesProgress: { ...salesProgress, changeNullReason: "reason with change" } },
      { salesProgress: { ...salesProgress, extra: 1 } },
      { pricePosition: { types: [] } },
      { pricePosition: { types: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`u${i}`, pricePosition.types.studio])) } },
      { pricePosition: { types: { "": pricePosition.types.studio } } },
      { pricePosition: { types: { ["x".repeat(101)]: pricePosition.types.studio } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, value: 0 } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, currency: "GBP" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, statedValue: "10" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, statedCurrency: "GBP" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, rateAsOf: "2026-12-15T00:00:00Z" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, townMedian: 0 } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, ratio: "1" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, cohortSize: 4 } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, cohortSize: 5.5 } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, indicative: "yes" } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, extra: 1 } } } },
      { pricePosition: { types: { studio: { ...pricePosition.types.studio, missing: undefined } } } },
    ]) {
      expect(() => parseItem(baseItem({ facts: baseFacts(bad) }), "replace"), JSON.stringify(bad)).toThrow(/invalid_facts/);
    }

    const patched = mergePatchState(
      state,
      parseItem(
        {
          externalId: "jade",
          revision: 2,
          facts: {
            confidence: null,
            salesProgress: { ...salesProgress, sold: 20, soldShare: 0.476, change: null, changeNullReason: "revised" },
          },
        },
        "patch",
      ),
    );
    expect(patched.facts.confidence).toBeNull();
    expect(patched.facts.salesProgress).toMatchObject({ sold: 20, soldShare: 0.476, change: null, changeNullReason: "revised" });
    expect(patched.facts.pricePosition).toEqual(pricePosition);
    const omitted = mergePatchState(patched, parseItem({ externalId: "jade", revision: 3, facts: { developer: "Other" } }, "patch"));
    expect(omitted.facts.confidence).toBeNull();
    expect(omitted.facts.salesProgress).toEqual(patched.facts.salesProgress);
    expect(omitted.facts.pricePosition).toEqual(pricePosition);
    const cleared = mergePatchState(
      omitted,
      parseItem({ externalId: "jade", revision: 4, facts: { confidence: null, salesProgress: null, pricePosition: null } }, "patch"),
    );
    expect(cleared.facts.salesProgress).toBeNull();
    expect(cleared.facts.pricePosition).toBeNull();
  });

  it("requires facts on replace/backfill and allows payload-free tombstones", () => {
    expect(() => parseItem({ externalId: "jade", revision: 1 }, "replace")).toThrow(/facts_required/);
    const tombstone = parseItem({ externalId: "jade", revision: 4, withdrawn: true, replacementSourceId: null }, "replace");
    expect(tombstone.tombstone).toBe(true);
    const state = buildReplaceState(tombstone);
    expect(state.withdrawn).toBe(true);
    expect(state.facts).toBeTruthy();
    expect(() =>
      parseItem({ externalId: "jade", revision: 4, withdrawn: true, facts: baseFacts() }, "replace"),
    ).toThrow(/tombstone_payload_not_allowed/);
    expect(() => parseItem({ externalId: "jade", revision: 1 }, "patch")).toThrow(/empty_patch/);
  });

  it("validates reconcile digests and full listings", () => {
    expect(parseReconcileItem({ externalId: "jade", revision: 2, semanticHash: HASH_A })).toEqual({ externalId: "jade", revision: 2, semanticHash: HASH_A });
    expect(() => parseReconcileItem({ externalId: "jade", revision: 2, semanticHash: "short" })).toThrow(IngestValidationError);
    expect(() => parseReconcileItem({ externalId: "jade", revision: 2, semanticHash: HASH_A, extra: 1 })).toThrow(/unknown_field/);
    expect(parseReconcileItem(baseItem())).toEqual({ externalId: "jade", revision: 1, semanticHash: "" });
  });
});

describe("ingest media rules", () => {
  it("accepts a well-formed media entry with structured provenance", () => {
    const entry = mediaEntry(HASH_A);
    const decision = evaluateMediaEntry(entry, "media", SOURCE);
    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.provenance).toEqual(entry.usage_provenance);
      expect(isCoverEligible(decision.entry)).toBe(true);
    }
  });

  it("rejects Drive/Docs source_page hosts, credentials and bad provenance shapes", () => {
    expect(sourcePageProblem("https://drive.google.com/file/d/abc")).toMatch(/Drive/);
    expect(sourcePageProblem("https://docs.google.com/document/d/abc")).toMatch(/Drive/);
    expect(sourcePageProblem("https://evidence.example/permalink?token=secret")).toMatch(/credential/);
    expect(sourcePageProblem("https://evidence.example/permalink?X-Amz-Signature=abc")).toMatch(/credential/);
    expect(sourcePageProblem("https://evidence.example/permalink/jade")).toBeNull();
    expect(usageProvenanceProblem({ basis: "developer_shared", reviewed_mapping_ref: null, shareability: null, reviewed_at: null }).ok).toBe(true);
    expect(usageProvenanceProblem({ basis: "developer_shared", reviewed_mapping_ref: null, shareability: null }).ok).toBe(false);
    expect(usageProvenanceProblem("developer_shared").ok).toBe(false);
    expect(usageProvenanceProblem({ basis: "unknown", reviewed_mapping_ref: null, shareability: null, reviewed_at: null }).ok).toBe(false);
  });

  it("rejects unsupported kind/category/document/not-real-estate and construction in media", () => {
    const cases: [Parameters<typeof evaluateMediaEntry>[0], string][] = [
      [mediaEntry(HASH_A, { kind: "document" }), "media_category_not_allowed"],
      [mediaEntry(HASH_A, { kind: "video" }), "media_kind_not_enabled"],
      [mediaEntry(HASH_A, { kind: "unit" }), "media_kind_not_enabled"],
      [mediaEntry(HASH_A, { kind: "property", category: "floor_plan" }), "media_category_not_allowed"],
      [mediaEntry(HASH_A, { kind: "floor_plan", category: "floor_plan" }), "ok"],
      [mediaEntry(HASH_A, { is_real_estate: false }), "media_not_real_estate"],
      [mediaEntry(HASH_A, { category: "construction" }), "construction_belongs_in_construction_updates"],
      [mediaEntry(HASH_A, { captured_at_basis: "first_seen" }), "ok"],
      [mediaEntry(HASH_A, { captured_at_basis: "resync" }), "media_captured_at_basis_invalid"],
      [mediaEntry(HASH_A, { usage_provenance: null }), "media_provenance_missing"],
      [mediaEntry(HASH_A, { source_page: "https://drive.google.com/file/d/x" }), "media_source_page_not_allowed"],
      [mediaEntry(HASH_A, { url: "http://static.casamigo.net/x.webp" }), "media_url_invalid"],
      [mediaEntry(HASH_A, { url: "https://127.0.0.1/x.webp" }), "media_url_not_allowed"],
      [mediaEntry(HASH_A, { url: "https://evil.example/x.webp" }), "media_host_not_allowed"],
    ];
    for (const [entry, expected] of cases) {
      const decision = evaluateMediaEntry(entry, "media", SOURCE);
      expect(decision.ok, expected).toBe(expected === "ok");
      if (!decision.ok) expect(decision.reason).toBe(expected);
    }
    const construction = constructionEntry(HASH_B);
    expect(evaluateMediaEntry(construction, "construction", SOURCE).ok).toBe(true);
    expect(evaluateMediaEntry(mediaEntry(HASH_A, { category: "interior" }), "construction", SOURCE)).toMatchObject({ ok: false, reason: "media_category_not_allowed" });
  });
});
