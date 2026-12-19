import { describe, expect, it } from "vitest";

import { MESSAGE_LIMIT, NOTHING_YET, isDump, recordFrom, tooLongNote } from "../src/lib/intake";

/**
 * The intake is the owner's first contact with the product, so its failure modes are the expensive
 * ones. Three of them are pinned here, each one seen in a real record:
 *
 * - a pasted list of points is treated as one answer and the record is read out of it;
 * - a message is never cut to a short limit in silence;
 * - asking for the record before anything has been said asks for the business instead of claiming
 *   the model could not read words that were never written.
 */
const paste = `The business is called Fern & Fig, a plant shop in Ghent.
We sell houseplants, pots and repotting kits.
We run a Saturday morning workshop.
People come to the shop; we don't deliver.
Open Tuesday to Saturday, 10 to 6.
We've been here since 1998.`;

describe("a pasted answer is a dump of the business", () => {
  it("recognises a list of points", () => {
    expect(isDump(paste)).toBe(true);
  });

  it("recognises a long paragraph without line breaks", () => {
    expect(isDump("We are a plant shop. ".repeat(30))).toBe(true);
  });

  it("leaves a one-line answer to the conversation", () => {
    expect(isDump("Fern & Fig, a plant shop in Ghent.")).toBe(false);
  });

  it("keeps far more than any real answer needs", () => {
    // The old limit cut a message at 2,000 characters and stored it at 4,000, which silently
    // dropped points from exactly the owners who took the trouble to write them all down.
    expect(MESSAGE_LIMIT).toBeGreaterThanOrEqual(20_000);
    expect(paste.length).toBeLessThan(MESSAGE_LIMIT);
  });

  it("says so rather than cutting in silence", () => {
    expect(tooLongNote(MESSAGE_LIMIT)).toContain(MESSAGE_LIMIT.toLocaleString("en"));
    expect(tooLongNote(MESSAGE_LIMIT)).toMatch(/send the rest/i);
  });
});

describe("the record is never empty and never invents", () => {
  it("keeps the owner's own words as the brief when the model returns nothing", () => {
    const { patch, brief } = recordFrom(null, paste);
    expect(patch).toEqual({});
    expect(brief).toBe(paste.slice(0, 4000));
  });

  it("uses the model's brief when it wrote one", () => {
    const { brief } = recordFrom(
      {
        name: "Fern & Fig",
        language: "en",
        audience: null,
        market: "Ghent",
        brand_voice: null,
        services: ["houseplants"],
        topics: [],
        goals: [],
        competitors: [],
        facts: [],
        brief: "A plant shop in Ghent, open Tuesday to Saturday.",
      },
      paste,
    );
    expect(brief).toBe("A plant shop in Ghent, open Tuesday to Saturday.");
  });

  it("falls back to the owner's words when the model shaped nothing", () => {
    const { patch, brief } = recordFrom(
      {
        name: null,
        language: "en",
        audience: null,
        market: null,
        brand_voice: null,
        services: [],
        topics: [],
        goals: [],
        competitors: [],
        facts: [],
        brief: "  ",
      },
      paste,
    );
    expect(brief).toBe(paste.slice(0, 4000));
    expect(patch.name).toBeNull();
  });
});

describe("asking for the record before anything was said", () => {
  it("asks for the business, and does not blame the model", () => {
    expect(NOTHING_YET).toMatch(/haven't got anything from you yet/i);
    expect(NOTHING_YET).not.toMatch(/could not read/i);
  });
});
