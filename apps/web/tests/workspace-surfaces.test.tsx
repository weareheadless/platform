import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DeleteConfirmationForm, NativeSurface, SurfaceTrigger, WorkspaceSurfaces } from "../src/components/workspace-surfaces";
import { ChangeReceipt, WebmasterChat } from "../src/components/webmaster-chat";
import type { SiteRow } from "../src/lib/sites";
import type { StoredMessage } from "../src/lib/webmaster";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }) }));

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

  it("keeps the site and chat mounted with a collapsed Ask launcher", () => {
    const html = renderToStaticMarkup(<WorkspaceSurfaces site={<div>Live site</div>} conversation={<div>Chat</div>} dialogs={null} />);
    expect(html).toContain('aria-controls="editor-chat"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('id="editor-chat"');
    expect(html).toContain('Live site');
    expect(html).toContain('Chat');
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

  it("routes held changes through their review link and offers no separate bulk publish control", () => {
    const site = {
      id: "site-a",
      customer_id: "customer-a",
      name: "Sample site",
      url: "https://example.com",
      status: "ready",
      brief: null,
      brief_used_at: null,
    } as unknown as SiteRow;
    const message = {
      id: "message-1",
      role: "assistant",
      body: "I changed two pages.",
      cards: [
        { collection: "pages", id: "page-1", title: "Home", previewUrl: null, status: null, href: "/c/customer-a/preview/pending-1", kind: "pending" },
        { collection: "pages", id: "page-2", title: "About", previewUrl: null, status: "published", kind: "content" },
      ],
      snapshot_id: null,
      undo_writes: [],
      created_at: "2026-12-01T10:00:00Z",
    } as unknown as StoredMessage;
    const html = renderToStaticMarkup(
      <WebmasterChat customerId="customer-a" site={site} messages={[message]} snapshots={[]} />,
    );
    expect(html).toContain("Approve · Home");
    expect(html).toContain("✓ About");
    expect(html).not.toContain("Put them on my site");
    expect(html).not.toContain("chat-pending");
  });
});
