import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteFrame } from "@/components/site-frame";

/**
 * When a change has been proposed, the frame opens on the change and says so.
 *
 * The address bar used to read the live host whatever was in the frame, so a sketched page looked
 * like the live one. It now reads "Preview" with the site's own host, the status line says it is
 * not live, and a Live/Preview switch is the way back.
 */

const live = { url: "https://www.example.com", version: "v1", working: false };

describe("the site frame", () => {
  it("shows the live site when nothing is proposed", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} />);
    expect(html).toContain("Online");
    expect(html).toContain("www.example.com");
    expect(html).not.toContain("Preview · not live");
    expect(html).toContain('src="https://www.example.com/?v=v1"');
  });

  it("opens on the proposed change, and the address says it is a preview", () => {
    const html = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ src: "/c/tenant-a/preview/p1/frame", label: "www.example.com" }} />,
    );
    expect(html).toContain("Preview · not live");
    expect(html).toContain("address-flag");
    expect(html).toContain(">Preview<");
    expect(html).toContain('src="/c/tenant-a/preview/p1/frame?path=%2F"');
    // The live address is not what the bar shows while previewing.
    expect(html).not.toContain('href="https://www.example.com"');
    expect(html).toContain("Live");
    expect(html).toContain("Preview");
  });

  it("draws the sketch inside the site's own frame, not our page around it", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} preview={{ src: "/c/tenant-a/preview/p1/frame", label: "www.example.com" }} />);
    expect(html).not.toContain("Proposed · not live");
    expect(html).not.toContain("Open the pull request");
  });
});
