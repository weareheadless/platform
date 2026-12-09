import { describe, expect, it } from "vitest";

import { WIX_CAPABILITIES } from "@/lib/connectors/wix-headless";
import { WIX_NOTE } from "@/lib/site-connector";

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

  it("still says page copy, the menu and the footer are code", () => {
    expect(WIX_NOTE).toContain("page-text change needs the site's code");
    expect(WIX_NOTE).toContain("menu");
    expect(WIX_NOTE).toContain("footer");
  });

  it("reports the capability, so a refusal and a write cannot disagree", () => {
    expect(WIX_CAPABILITIES.siteText).toBe(true);
    expect(WIX_CAPABILITIES.pageCopy).toBe("deploy");
  });
});
