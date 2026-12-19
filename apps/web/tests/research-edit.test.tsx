import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatForm } from "../src/components/chat-form";
import { ResearchEdit } from "../src/components/research-edit";
import {
  EditorHandoffContext,
  clearEditorHandoff,
  editorHandoffKey,
  takeEditorHandoff,
  writeEditorHandoff,
} from "../src/components/workspace-surfaces";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("Update website handoff", () => {
  it("renders the Update website button", () => {
    const html = renderToStaticMarkup(
      <ResearchEdit customerId="customer-a" siteId="site-a" instruction="Explain the holiday cutoff." />,
    );
    expect(html).toContain("<button");
    expect(html).toContain("Update website");
  });

  it("keeps the handoff scoped to one customer and site and consumes it once", () => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    expect(writeEditorHandoff("customer-a", "site-a", "Prepare a change.\n\nDo not publish.")).toBe(true);
    const key = editorHandoffKey("customer-a", "site-a");
    expect(key).toContain("customer-a");
    expect(key).toContain("site-a");
    expect(editorHandoffKey("customer-a", "site-b")).not.toBe(key);

    expect(takeEditorHandoff("customer-b", "site-a")).toBeNull();
    expect(takeEditorHandoff("customer-a", "site-b")).toBeNull();
    expect(takeEditorHandoff("customer-a", "site-a")).toBe("Prepare a change.\n\nDo not publish.");
    expect(takeEditorHandoff("customer-a", "site-a")).toBeNull();
  });

  it("handles unavailable storage without throwing", () => {
    const blocked = {};
    Object.defineProperty(blocked, "sessionStorage", { get() { throw new Error("blocked"); } });
    vi.stubGlobal("window", blocked);
    expect(writeEditorHandoff("customer-a", "site-a", "x")).toBe(false);
    expect(takeEditorHandoff("customer-a", "site-a")).toBeNull();
    expect(() => clearEditorHandoff("customer-a", "site-a")).not.toThrow();

    const failing = memoryStorage();
    failing.setItem = () => { throw new Error("quota"); };
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("sessionStorage", failing);
    expect(writeEditorHandoff("customer-a", "site-a", "x")).toBe(false);
  });

  it("returns the instruction even when removing it fails", () => {
    const storage = memoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    storage.setItem(editorHandoffKey("customer-a", "site-a"), "Keep this once");
    storage.removeItem = () => { throw new Error("read-only"); };
    expect(takeEditorHandoff("customer-a", "site-a")).toBe("Keep this once");
  });

  it("puts a handed-over instruction in the composer unsent, preserving an existing draft", () => {
    const handoff = { instruction: "Prepare a website change from research.", consume: vi.fn() };
    const html = renderToStaticMarkup(
      <EditorHandoffContext.Provider value={handoff}>
        <ChatForm action={async () => {}} />
      </EditorHandoffContext.Provider>,
    );
    expect(html).toContain("Prepare a website change from research.");
    expect(html).toContain('type="submit"');

    const existing = renderToStaticMarkup(
      <EditorHandoffContext.Provider value={{ instruction: "New instruction", consume: vi.fn() }}>
        <ChatForm action={async () => {}} initialDraft="My unfinished draft" />
      </EditorHandoffContext.Provider>,
    );
    expect(existing).toContain("My unfinished draft");
    expect(existing).not.toContain("New instruction");
  });
});
