import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SiteFrame } from "@/components/site-frame";

/**
 * The window names what is actually in its frame.
 *
 * With no preview and no loading placeholder it draws the actual live public site, so the status
 * and address flag say "Live site". A waiting change — an unpublished draft or a private preview
 * URL — still says it is a preview and not live, and a starting placeholder is still loading.
 * While the site is being edited the same window sweeps, even over a change that is already shown.
 */

const live = { url: "https://www.example.com", version: "v1", working: false };
const change = { src: "/c/tenant-a/preview/p1/frame", revision: "p1:2026-12-07T00:00:00Z", label: "www.example.com" };

describe("the site frame", () => {
  it("labels the actual live public site as Live site in the status and address flag", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} />);
    expect(html).toContain('data-state="live"');
    expect(html).toContain('class="address-flag">Live site</b>');
    expect(html).toContain('class="status" data-state="live"');
    expect(html).toContain(">Live site</span>");
    expect(html).not.toContain(">Preview<");
    expect(html).not.toContain(">Updated · preview<");
    expect(html).not.toContain('data-preview="true"');
    expect(html).toContain("www.example.com");
    // The live site is still the address the bar links to.
    expect(html).toContain('href="https://www.example.com"');
    expect(html).toContain('src="https://www.example.com/?v=v1"');
  });

  it("shows a waiting change in the same window, and says it is not live", () => {
    const html = renderToStaticMarkup(<SiteFrame {...live} preview={change} />);
    expect(html).toContain("Preview · change not live");
    expect(html).toContain("address-flag");
    expect(html).toContain('class="address-flag">Preview</b>');
    expect(html).toContain('data-preview="true"');
    expect(html).toContain('src="/c/tenant-a/preview/p1/frame?path=%2F"');
    // No switch that would turn the design window into the live site.
    expect(html).not.toContain(">Live<");
    expect(html).not.toContain(">Live site<");
  });

  it("never labels a private preview URL as the live site", () => {
    const privateFrame = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ ...change, src: "https://preview.example/private-frame" }} />,
    );
    expect(privateFrame).toContain("Preview · change not live");
    expect(privateFrame).toContain('class="address-flag">Preview</b>');
    expect(privateFrame).not.toContain(">Live site");

    // A private preview URL passed as the frame's URL while loading is also not live.
    const starting = renderToStaticMarkup(
      <SiteFrame {...live} placeholder={<p>Starting your workspace</p>} />,
    );
    expect(starting).toContain(">Starting</span>");
    expect(starting).toContain('class="address-flag">Preview</b>');
    expect(starting).not.toContain(">Live site");
    expect(starting).toContain('aria-label="Loading preview"');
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

    // A first build, with no change to show, sweeps over the live site; the working state stays
    // Updating, while the address flag still names the live frame it is over.
    const overLive = renderToStaticMarkup(<SiteFrame {...live} working />);
    expect(overLive).toContain('class="scan"');
    expect(overLive).toContain('data-state="working"');
    expect(overLive).toContain(">Updating</span>");
    expect(overLive).toContain('class="address-flag">Live site</b>');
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

  it("opens the working copy on its own host with its route in the path and no sandbox", () => {
    const working = {
      src: "https://wabcdefghijklmnop.weareheadless.site",
      revision: "working:p1:t1",
      label: "www.example.com",
      kind: "working" as const,
    };
    const html = renderToStaticMarkup(
      <SiteFrame {...live} preview={working} progress={<span className="progress-marker">1m</span>} />,
    );
    expect(html).toContain('src="https://wabcdefghijklmnop.weareheadless.site/"');
    expect(html).toContain("Working copy · not live");
    expect(html).not.toContain("sandbox=");
    const stage = html.slice(html.indexOf("viewer-stage"));
    expect(stage).toContain("progress-marker");
    expect(html).not.toContain("viewerProgress");
  });

  it("routes own review hosts directly and keeps legacy frame routes in the path query", () => {
    const review = {
      src: "https://r3lpimzuyo32by43k.weareheadless.site",
      revision: "review:stored-1:rev-abc",
      preparedRevision: "rev-abc",
      label: "www.example.com",
      kind: "change" as const,
    };
    const own = renderToStaticMarkup(<SiteFrame {...live} preview={review} />);
    expect(own).toContain('src="https://r3lpimzuyo32by43k.weareheadless.site/"');
    expect(own).not.toContain("?path=");
    const legacy = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ ...change, src: "https://preview.example/private-frame" }} />,
    );
    expect(legacy).toContain("?path=%2F");
  });

  it("keeps a sandbox only for a legacy relative frame, never for a site-zone host", () => {
    const relative = renderToStaticMarkup(<SiteFrame {...live} preview={change} />);
    expect(relative).toContain('sandbox="allow-scripts"');
    const host = renderToStaticMarkup(
      <SiteFrame {...live} preview={{ ...change, src: "https://r3lpimzuyo32by43k.weareheadless.site" }} />,
    );
    expect(host).not.toContain("sandbox=");
  });
});
