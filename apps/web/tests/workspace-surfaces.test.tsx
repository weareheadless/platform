import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeleteConfirmationForm, NativeSurface, SurfaceTrigger, WorkspaceSurfaces } from "../src/components/workspace-surfaces";
import { ChangeReceipt } from "../src/components/webmaster-chat";

describe("website editor surfaces", () => {
  it("uses native dialogs with labelled titles and explicit close controls", () => {
    const html = renderToStaticMarkup(
      <NativeSurface id="domain-sheet" title="Domain" description="Connect a domain">
        <p>Domain form</p>
      </NativeSurface>,
    );
    expect(html).toContain("<dialog");
    expect(html).toContain('aria-labelledby="domain-sheet-title"');
    expect(html).toContain('aria-describedby="domain-sheet-description"');
    expect(html).toContain('aria-label="Close Domain"');
  });

  it("provides a typed, field-labelled destructive confirmation without pre-disabling invalid input", () => {
    const html = renderToStaticMarkup(
      <DeleteConfirmationForm action={async () => {}} siteName="Sample site" />,
    );
    expect(html).toContain("Type <strong>Sample site</strong> to confirm");
    expect(html).toContain('name="confirm"');
    expect(html).toContain("This cannot be undone.");
    expect(html).not.toContain("disabled");
  });

  it("exposes explicit mobile Site and Conversation modes", () => {
    const html = renderToStaticMarkup(<WorkspaceSurfaces site={<div>Live site</div>} conversation={<div>Chat</div>} dialogs={null} />);
    expect(html).toContain('aria-label="Editor view"');
    expect(html).toContain('aria-pressed="true">Site</button>');
    expect(html).toContain('aria-pressed="false">Conversation</button>');
  });

  it("uses a named trigger for a sheet", () => {
    const html = renderToStaticMarkup(<SurfaceTrigger target="domain-sheet">Domain settings</SurfaceTrigger>);
    expect(html).toContain('type="button"');
    expect(html).toContain("Domain settings");
  });

  it("expands the complete change receipt instead of hiding titles in a tooltip", () => {
    const cards = Array.from({ length: 6 }, (_, index) => ({
      collection: "pages",
      id: `page-${index}`,
      title: `Changed page ${index + 1}`,
      previewUrl: null,
      status: "published",
    }));
    const html = renderToStaticMarkup(<ChangeReceipt cards={cards} />);
    expect(html).toContain("2 more changes");
    expect(html).toContain("<details");
    expect(html).toContain("Changed page 5");
    expect(html).toContain("Changed page 6");
    expect(html).not.toContain("title=");
  });
});
