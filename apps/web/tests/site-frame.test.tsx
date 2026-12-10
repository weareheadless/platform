import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SiteFrame } from "@/components/site-frame";

/**
 * The design window is always a preview.
 *
 * It exists to show the site while it is being changed, so it never presents itself as the live
 * address: the bar carries a Preview flag over the site's own host in every state, and the live
 * site is a separate link. When a change is waiting, the same window shows the change. While the
 * site is being edited the same window sweeps, even over a change that is already shown.
 */

const live = { url: "https://www.example.com", version: "v1", working: false };
const change = { src: "/c/tenant-a/preview/p1/frame", revision: "p1:2026-12-07T00:00:00Z", label: "www.example.com" };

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
    const html = renderToStaticMarkup(<SiteFrame {...live} preview={change} />);
    expect(html).toContain("Preview · change not live");
    expect(html).toContain("address-flag");
    expect(html).toContain('src="/c/tenant-a/preview/p1/frame?path=%2F"');
    // No switch that would turn the design window into the live site.
    expect(html).not.toContain(">Live<");
  });

  it("draws the change inside the site's own frame, not our page around it", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} preview={change} />);
    expect(html).not.toContain("Proposed · not live");
    expect(html).not.toContain("Open the pull request");
  });

  it("carries the revision the workspace prepared, so the window and a picture name one revision", () => {
    const html = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ ...change, preparedRevision: "rev-1a2b3c4d5e6f7a8b" }} />,
    );
    expect(html).toContain('data-revision="rev-1a2b3c4d5e6f7a8b"');
    expect(html).toContain("Revision rev-1a2b3c4d5e6f7a8b of your site");
    // A change with no revision of its own — an approximation, or a held content change — names
    // none, and the window must not invent one.
    expect(renderToStaticMarkup(<SiteFrame {...live} preview={change} />)).not.toContain("data-revision=");
  });

  it("sweeps while the site is being edited, over an already-shown change too", () => {
    const overChange = renderToStaticMarkup(<SiteFrame {...live} working preview={change} />);
    // The sweep is visible, the working state is what the bar says, and the change is still drawn.
    expect(overChange).toContain('class="scan"');
    expect(overChange).toContain('data-state="working"');
    expect(overChange).toContain("Updating");
    expect(overChange).not.toContain("Preview · change not live");
    expect(overChange).toContain('src="/c/tenant-a/preview/p1/frame?path=%2F"');

    // A first build, with no change to show, sweeps over the live site.
    const overLive = renderToStaticMarkup(<SiteFrame {...live} working />);
    expect(overLive).toContain('class="scan"');
  });

  it("sweeps only while editing, and an idle window has none", () => {
    expect(renderToStaticMarkup(<SiteFrame {...live} />)).not.toContain('class="scan"');
    expect(renderToStaticMarkup(<SiteFrame {...live} preview={change} />)).not.toContain('class="scan"');
    // The sweep is a decorative overlay: it never stands in the way of the preview controls.
    expect(renderToStaticMarkup(<SiteFrame {...live} working />)).toContain('class="scan" aria-hidden="true"');
  });

  it("sweeps with the existing rule, decoratively, and still stops under reduced motion", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/app/globals.css", import.meta.url)), "utf8");
    const scan = css.match(/\.scan\s*\{[^}]*\}/)?.[0] ?? "";
    expect(scan).toContain("background: linear-gradient");
    expect(scan).toContain("pointer-events: none");
    expect(css).toContain("@keyframes scan");
    // The vertical sweep is switched off for anyone who asked for less motion.
    expect(css).toMatch(/\.scan[^{]*\{[^}]*animation:\s*none/);
  });
});
