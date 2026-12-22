import { describe, expect, it } from "vitest";

import { WIX_CAPABILITIES } from "@/lib/connectors/wix-headless";
import { CODE_UNAVAILABLE_NOTE, WIX_NOTE } from "@/lib/site-connector";

/**
 * Header and page text are code on every site, Wix included (SITE-STANDARD rules 1 and 2).
 *
 * The Wix note used to tell the assistant the header's words were rows in a CMS collection and
 * could be changed with no release. They are code now: every header and page-text change is a
 * code proposal and a release, and the note must never point the model at a CMS collection for
 * them.
 */

describe("what the prompt says about a Wix site", () => {
  it("treats the header and footer as code, never a CMS collection", () => {
    expect(WIX_NOTE).not.toContain("SiteText");
    expect(WIX_NOTE).toContain("header and the footer");
    expect(WIX_NOTE).toMatch(/pages and its header are built from code/i);
    expect(WIX_NOTE).toMatch(/page-text or header change needs the site's code/i);
  });

  it("says a content change is a draft the owner publishes in Wix, never live as it is written", () => {
    /* The owner's request changed a row and the site showed it before she could look at it. The
       note is where the model learns the order: a draft, published by the owner — never "done". */
    expect(WIX_NOTE).toMatch(/as drafts/i);
    expect(WIX_NOTE).toMatch(/publishes it in Wix/i);
    expect(WIX_NOTE).toMatch(/keeps no drafts refuses the write/i);
    expect(WIX_NOTE).toMatch(/never that it is done or live/i);
  });


  it("still says the menu and the footer are code", () => {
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
    expect(WIX_CAPABILITIES.siteText).toBe(false);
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
