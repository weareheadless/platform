import { describe, expect, it } from "vitest";

import { WIX_CAPABILITIES } from "@/lib/connectors/wix-headless";
import { CODE_UNAVAILABLE_NOTE, WIX_NOTE } from "@/lib/site-connector";

/**
 * The header's own words are content on this provider, and the prompt says so.
 *
 * The owner asked the assistant to change the line beside the logo and it answered that a header
 * is a code change. That answer was true when the words were typed into the site's Header.astro;
 * they are now rows in the Wix collection `SiteText`, which the connector already writes. The
 * note is the only place the model learns that, so it is what this test holds.
 */

describe("what the prompt says about a Wix site", () => {
  it("names the collection that holds the header's words, and both of their languages", () => {
    expect(WIX_NOTE).toContain("SiteText");
    expect(WIX_NOTE).toContain("wordmark");
    expect(WIX_NOTE).toContain("tagline");
    expect(WIX_NOTE).toContain("place");
    expect(WIX_NOTE).toMatch(/"en" and "es"/);
    expect(WIX_NOTE).toContain("no release");
  });

  it("says a content change is held for the owner, not live as it is written", () => {
    /* The owner's request changed a row and the site showed it before she could look at it. The
       note is where the model learns the order: prepared, drawn, approved — never "done". */
    expect(WIX_NOTE).toMatch(/nothing you write there is live/i);
    expect(WIX_NOTE).toMatch(/approve/i);
    expect(WIX_NOTE).toMatch(/never that it is done or live/i);
  });

  it("still says page copy, the menu and the footer are code", () => {
    expect(WIX_NOTE).toContain("page-text change needs the site's code");
    expect(WIX_NOTE).toContain("menu");
    expect(WIX_NOTE).toContain("footer");
  });

  it("says a design ask is one CSS rule, not a rewrite", () => {
    /* The owner asked to space out the letters under her name and the turn burned its whole
       answer thinking about the design. The note now names the shape of that change. */
    expect(WIX_NOTE).toMatch(/design ask/i);
    expect(WIX_NOTE).toMatch(/one exact replacement: the rule/i);
    expect(WIX_NOTE).toMatch(/never the whole file/i);
  });

  it("reports the capability, so a refusal and a write cannot disagree", () => {
    expect(WIX_CAPABILITIES.siteText).toBe(true);
    expect(WIX_CAPABILITIES.pageCopy).toBe("deploy");
    expect(WIX_CAPABILITIES.codeRead).toBe(true);
  });

  it("tells the model it can read the code that draws the pages", () => {
    /* The refusal that started this ("a header is code") is true, and useless. The model can read
       the repository now, so the note must name the tools and demand the file and the lines
       instead of a bare "I can't". */
    expect(WIX_NOTE).toContain("code_tree");
    expect(WIX_NOTE).toContain("code_read");
    expect(WIX_NOTE).toMatch(/line numbers/i);
    expect(WIX_NOTE).toMatch(/file and the lines/i);
    expect(WIX_NOTE).toMatch(/no repository mapped/i);
    expect(WIX_NOTE).toContain("code_propose");
    expect(WIX_NOTE).toMatch(/proposal/);
  });

  it("treats the GitHub credential as an option, not a requirement", () => {
    /* A site with no credential keeps every other tool; the note says the code cannot be read,
       and nothing about the rest of the connector changes. */
    expect(CODE_UNAVAILABLE_NOTE).toMatch(/not available to you/);
    expect(CODE_UNAVAILABLE_NOTE).toMatch(/no GitHub credential/);
    expect(CODE_UNAVAILABLE_NOTE).toMatch(/do not guess/);
  });
});
