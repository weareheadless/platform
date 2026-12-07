import { describe, expect, it } from "vitest";

import { mergeBlocks, partitionSections, resolvePhotosBestEffort, validateSectionGroup } from "../src/lib/webmaster";

/**
 * The home page's sections are split into contiguous groups and written by parallel writers, then
 * joined back into the one page by `_key` and saved once. The split is transport (which blocks go
 * to which writer) and the join is arithmetic; these tests pin both, and the check that a writer
 * never drops or reorders a section of its group.
 */
const page = [
  { _key: "hero", _type: "hearth_hero", _version: 1, headline: "One" },
  { _key: "ribbon", _type: "hearth_ribbon", _version: 1, text: "Two" },
  { _key: "deck", _type: "hearth_deck", _version: 1, headline: "Three" },
  { _key: "story", _type: "hearth_story", _version: 1, body: "Four" },
  { _key: "snapshots", _type: "hearth_snapshots", _version: 1, headline: "Five" },
  { _key: "banner", _type: "hearth_banner", _version: 1, text: "Six" },
  { _key: "visit", _type: "hearth_visit", _version: 1, headline: "Seven" },
];
const pageKeys = new Set(page.map((block) => block._key));

describe("splitting a page's sections into writer groups", () => {
  it("keeps every section, in order, in contiguous balanced groups", () => {
    const groups = partitionSections(page, 3);
    expect(groups.map((group) => group.map((block) => block._key))).toEqual([
      ["hero", "ribbon", "deck"],
      ["story", "snapshots"],
      ["banner", "visit"],
    ]);
    // Nothing is lost and nothing moves: the groups are the page, in order.
    expect(groups.flat()).toEqual(page);
  });

  it("spreads a shorter page over two groups, and never makes more groups than sections", () => {
    expect(partitionSections(page.slice(0, 3), 2).map((group) => group.map((block) => block._key))).toEqual([
      ["hero", "ribbon"],
      ["deck"],
    ]);
    expect(partitionSections(page.slice(0, 2), 3)).toHaveLength(2);
  });

  it("is one group when there is nothing to split", () => {
    expect(partitionSections(page, 1)).toEqual([page]);
    expect(partitionSections(page.slice(0, 1), 3)).toEqual([page.slice(0, 1)]);
  });
});

describe("checking one writer's group", () => {
  const group = partitionSections(page, 3)[1]!;

  it("accepts every block of the group, in the page's order", () => {
    const rewritten = group.map((block) => ({ ...block, headline: "rewritten" }));
    const checked = validateSectionGroup(group, rewritten, pageKeys);
    expect(checked).toEqual({ blocks: rewritten, removed: [] });
  });

  it("refuses a group with a section missing, and names it", () => {
    const checked = validateSectionGroup(group, [group[0]!], pageKeys);
    expect(checked).toHaveProperty("error");
    expect((checked as { error: string }).error).toContain("snapshots");
  });

  it("refuses a group whose sections are reordered", () => {
    const checked = validateSectionGroup(group, [group[1]!, group[0]!], pageKeys);
    expect(checked).toHaveProperty("error");
    expect((checked as { error: string }).error).toContain("order");
  });

  it("refuses a section that belongs to another writer", () => {
    const checked = validateSectionGroup(group, [...group, page[0]!], pageKeys);
    expect(checked).toHaveProperty("error");
    expect((checked as { error: string }).error).toContain("another writer");
  });

  it("refuses a block that lost its _type or _version", () => {
    const checked = validateSectionGroup(group, [{ _key: "story" }, { _key: "snapshots", _type: "hearth_snapshots", _version: 1 }], pageKeys);
    expect(checked).toHaveProperty("error");
    expect((checked as { error: string }).error).toContain("_type");
  });

  it("takes a removal marker: the section is present, and code removes it", () => {
    const checked = validateSectionGroup(
      group,
      [{ _key: "story", remove: true }, { _key: "snapshots", _type: "hearth_snapshots", _version: 1, headline: "kept" }],
      pageKeys,
    );
    expect(checked).toEqual({ blocks: [{ _key: "snapshots", _type: "hearth_snapshots", _version: 1, headline: "kept" }], removed: ["story"] });
  });

  it("refuses a block that changed its _type, so a section keeps its identity", () => {
    const checked = validateSectionGroup(group, [{ _key: "story", _type: "hearth_deck", _version: 1 }, group[1]!], pageKeys);
    expect(checked).toHaveProperty("error");
    expect((checked as { error: string }).error).toContain("_type");
  });

  it("keeps a new section the page does not have yet", () => {
    const added = { _key: "products", _type: "hearth_products", _version: 1, headline: "From your content" };
    const checked = validateSectionGroup(group, [...group, added], pageKeys);
    expect(checked).toEqual({ blocks: [...group, added], removed: [] });
  });

  it("refuses a new section with no _type, and a reply that is not a list", () => {
    expect(validateSectionGroup(group, [...group, { _key: "products" }], pageKeys)).toHaveProperty("error");
    expect(validateSectionGroup(group, "not a list", pageKeys)).toHaveProperty("error");
  });
});

/**
 * A group writer has written its whole group and cannot retry one field, so a photo the library
 * refuses must leave that image out of its block (mergeBlocks then keeps the page's own image),
 * never cost the group's text. The single writer instead gets the error and retries.
 */
describe("a group's photos, resolved best effort", () => {
  const blocks = [
    { _key: "hearth-hero", _type: "hearth_hero", _version: 1, headline: "Country loaves and rye", image: { photo_id: "p1", alt: "A loaf" } },
    { _key: "hearth-deck", _type: "hearth_deck", _version: 1, headline: "Today, on the counter" },
  ];

  it("keeps the writer's text and drops only the image the library refused", async () => {
    const runPhoto = Object.assign(async () => ({ text: "Error: photos are unavailable right now (the photo library's hourly limit is reached)." }), { unavailable: false });
    const out = (await resolvePhotosBestEffort(blocks, runPhoto)) as Record<string, unknown>[];
    expect(out[0]).toEqual({ _key: "hearth-hero", _type: "hearth_hero", _version: 1, headline: "Country loaves and rye" });
    expect(out[1]).toEqual(blocks[1]);
  });

  it("puts the photo's value in when the library answers", async () => {
    const runPhoto = Object.assign(async () => ({ text: JSON.stringify({ image_field_value: { provider: "unsplash", id: "p1", meta: { photographer: "Ada" } } }) }), { unavailable: false });
    const out = (await resolvePhotosBestEffort(blocks, runPhoto)) as Record<string, unknown>[];
    expect((out[0]!.image as { id: string }).id).toBe("p1");
    expect(out[0]!.headline).toBe("Country loaves and rye");
  });
});

describe("joining the groups back into one page", () => {
  it("merges every group by _key, removes what a writer marked, and keeps the page's order", () => {
    const groups = partitionSections(page, 3);
    // Group 1 rewrites its sections; group 2 marks "story" for removal and rewrites "snapshots";
    // group 3 sends its sections untouched.
    const replies: unknown[] = [
      groups[0]!.map((block) => ({ ...block, headline: "New" })),
      [{ _key: "story", remove: true }, { _key: "snapshots", _type: "hearth_snapshots", _version: 1, headline: "New" }],
      groups[2]!,
    ];
    const kept: Array<Record<string, unknown>> = [];
    const removed = new Set<string>();
    groups.forEach((group, index) => {
      const checked = validateSectionGroup(group, replies[index], pageKeys);
      if ("error" in checked) throw new Error(checked.error);
      kept.push(...checked.blocks);
      checked.removed.forEach((key) => removed.add(key));
    });

    const merged = mergeBlocks(page, kept);
    expect(merged).not.toBeNull();
    const content = merged!.merged.filter((block) => !removed.has(block._key as string));
    expect(content.map((block) => block._key)).toEqual(["hero", "ribbon", "deck", "snapshots", "banner", "visit"]);
    // Every block is whole: the fields a writer sent are in, the page's own fields are kept.
    expect(content[0]).toEqual({ _key: "hero", _type: "hearth_hero", _version: 1, headline: "New" });
    expect(content[3]).toEqual({ _key: "snapshots", _type: "hearth_snapshots", _version: 1, headline: "New" });
  });
});
