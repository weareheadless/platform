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
