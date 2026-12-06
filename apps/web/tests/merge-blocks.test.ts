import { describe, expect, it } from "vitest";

import { isPageEdit, mergeBlocks } from "../src/lib/webmaster";

/**
 * A page's content is one blocks array and the site's content_update replaces it whole
 * (measured on a disposable site: one block sent, six of seven gone). So runLoop merges the
 * blocks the model names into the page before sending it: a block it did not mention must
 * never be lost.
 */
describe("merging a page's blocks", () => {
  const page = [
    { _key: "hero", _type: "hearth_hero", _version: 1, headline: "The jobs we do", cta_label: "Call us", image: { id: "photo-1" } },
    { _key: "deck", _type: "hearth_deck", _version: 1, headline: "What we fix", limit: 5 },
    { _key: "visit", _type: "hearth_visit", _version: 1, headline: "Come in", hours: "Mon to Sat: 7am – 2pm" },
  ];

  it("keeps every block the model did not name, and only changes the field it sent", () => {
    const outcome = mergeBlocks(page, [{ _key: "hero", headline: "Power you don't have to think about" }]);
    expect(outcome).not.toBeNull();
    expect(outcome!.merged.map((block) => block._key)).toEqual(["hero", "deck", "visit"]);
    const hero = outcome!.merged[0]!;
    expect(hero.headline).toBe("Power you don't have to think about");
    // The rest of the block it sent is kept from the stored one, so a partial block is enough.
    expect(hero.cta_label).toBe("Call us");
    expect(hero.image).toEqual({ id: "photo-1" });
    expect(outcome!.changed).toEqual(["hero"]);
    // Nothing else moved.
    expect(outcome!.merged[1]).toEqual(page[1]);
    expect(outcome!.merged[2]).toEqual(page[2]);
  });

  it("keeps the page's order and lets one call change several blocks", () => {
    const outcome = mergeBlocks(page, [
      { _key: "deck", limit: 4 },
      { _key: "visit", hours: "Tue to Sun: 7am – 2pm" },
    ]);
    expect(outcome!.merged.map((block) => block._key)).toEqual(["hero", "deck", "visit"]);
    expect(outcome!.merged[1]!.limit).toBe(4);
    expect(outcome!.merged[1]!.headline).toBe("What we fix");
    expect(outcome!.merged[2]!.hours).toBe("Tue to Sun: 7am – 2pm");
    expect(outcome!.merged[0]).toEqual(page[0]);
  });

  it("appends a block that has no key yet, so new content is never dropped", () => {
    const outcome = mergeBlocks(page, [{ _type: "hearth_ribbon", text: "Open Monday to Saturday" }]);
    expect(outcome!.merged).toHaveLength(4);
    expect(outcome!.merged[3]!._type).toBe("hearth_ribbon");
    expect(outcome!.changed).toEqual([]);
    expect(outcome!.added).toBe(1);
    expect(outcome!.merged.slice(0, 3)).toEqual(page);
  });

  it("appends a block whose key the page does not have, rather than dropping the edit", () => {
    const outcome = mergeBlocks(page, [{ _key: "gone", headline: "Typo'd key" }]);
    expect(outcome!.merged).toHaveLength(4);
    expect(outcome!.merged[3]!._key).toBe("gone");
    expect(outcome!.added).toBe(1);
  });

  it("is a no-op when the model sends the whole page again (the old prompt's way)", () => {
    const rewritten = page.map((block) => ({ ...block, headline: `${block.headline}!` }));
    const outcome = mergeBlocks(page, rewritten);
    expect(outcome!.merged).toEqual(rewritten);
  });

  it("declines to merge what it cannot read, so the call is made as the model sent it", () => {
    expect(mergeBlocks(undefined, page)).toBeNull();
    expect(mergeBlocks([], page)).toBeNull();
    expect(mergeBlocks("not blocks", page)).toBeNull();
  });

  /**
   * The first build's writers are told which sections to drop, so their array is the page and
   * must replace it. Only a loop that sets `editBlocks` (the chat) gets this merge, which is
   * why a writer removing a block still works: it never reaches this function.
   */
  it("would keep a dropped block, which is why only the chat merge may use it", () => {
    const withoutDeck = page.filter((block) => block._key !== "deck");
    const outcome = mergeBlocks(page, withoutDeck);
    expect(outcome!.merged.map((block) => block._key)).toEqual(["hero", "deck", "visit"]);
    expect(outcome!.merged).not.toEqual(withoutDeck);
  });

  it("is an edit only when the model sends keys and does not ask for a replacement", () => {
    // A removal sends the page keyless with replaceBlocks, and an addition may be keyless too:
    // whether to merge is read from the call, never guessed from the array's shape.
    const withoutDeck = page.filter((block) => block._key !== "deck");
    expect(isPageEdit({ data: { content: [{ _key: "hero", headline: "x" }] } })).toBe(true);
    expect(isPageEdit({ data: { content: withoutDeck.map(({ _key, ...rest }) => rest) }, replaceBlocks: true })).toBe(false);
    expect(isPageEdit({ data: { content: withoutDeck } })).toBe(true);
  });
});
