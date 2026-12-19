import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceStarting } from "@/components/workspace-starting";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

/**
 * The window before there is a page in it.
 *
 * Two waits are shown, never one blurred "loading": the workspace itself (a fresh container copies
 * the site and installs it, a sleeping one is a few seconds) and the change's preview being built.
 * The test holds the words, the stage the panel marks, and that the frame is not drawn meanwhile.
 */
const prepare = async () => undefined;

describe("the window while the workspace comes up", () => {
  it("says a first start is the slow one, and marks the workspace step", () => {
    const html = renderToStaticMarkup(<WorkspaceStarting phase="workspace" cold prepare={prepare} />);
    expect(html).toContain("Starting your workspace");
    expect(html).toContain("first start");
    expect(html).toMatch(/data-state="now"[^>]*>Workspace|>Workspace<\/li>/);
    expect(html).toContain('data-state="now">Workspace');
    expect(html).not.toContain("<iframe");
  });

  it("says a wake is seconds, not minutes", () => {
    const html = renderToStaticMarkup(<WorkspaceStarting phase="workspace" cold={false} prepare={prepare} />);
    expect(html).toContain("Waking the workspace");
    expect(html).not.toContain("first start");
  });

  it("names the change whose preview is being built", () => {
    const html = renderToStaticMarkup(
      <WorkspaceStarting phase="preview" cold={false} prepare={prepare} preview="Set the line under the name wider" />,
    );
    expect(html).toContain("Preparing your preview");
    expect(html).toContain("Set the line under the name wider");
    expect(html).toContain('data-state="done">Workspace');
    expect(html).toContain('data-state="now">Preview');
  });

  it("says a failure is the workspace's, and stops the stages there", () => {
    const html = renderToStaticMarkup(<WorkspaceStarting phase="failed" cold={false} prepare={prepare} />);
    expect(html).toContain("could not start");
    expect(html).toContain('data-state="failed">Workspace');
    expect(html).not.toContain("Preparing your preview");
  });
});
