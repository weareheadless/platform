import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteFrame } from "@/components/site-frame";

/**
 * The design window is always a preview.
 *
 * It exists to show the site while it is being changed, so it never presents itself as the live
 * address: the bar carries a Preview flag over the site's own host in every state, and the live
 * site is a separate link. When a change is waiting, the same window shows the change.
 */

const live = { url: "https://www.example.com", version: "v1", working: false };

describe("the site frame", () => {
  it("shows the site as a preview, never as the live address", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} />);
    expect(html).toContain('data-preview="true"');
    expect(html).toContain("address-flag");
    expect(html).toContain(">Preview<");
    expect(html).toContain("www.example.com");
    expect(html).not.toContain("Online");
    // The live site is a link out, not the thing the bar claims to be.
    expect(html).toContain('href="https://www.example.com"');
    expect(html).toContain('src="https://www.example.com/?v=v1"');
  });

  it("shows a waiting change in the same window, and says it is not live", () => {
    const html = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ src: "/c/tenant-a/preview/p1/frame", label: "www.example.com" }} />,
    );
    expect(html).toContain("Preview · change not live");
    expect(html).toContain("address-flag");
    expect(html).toContain('src="/c/tenant-a/preview/p1/frame?path=%2F"');
    // No switch that would turn the design window into the live site.
    expect(html).not.toContain(">Live<");
  });

  it("draws the change inside the site's own frame, not our page around it", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} preview={{ src: "/c/tenant-a/preview/p1/frame", label: "www.example.com" }} />);
    expect(html).not.toContain("Proposed · not live");
    expect(html).not.toContain("Open the pull request");
  });
});
