import { describe, expect, it } from "vitest";

import { ContentItem } from "@platform/contracts/content";

import { madePostItem, publicationItem } from "../src/content/cicero";
import { editorialItem, editorialState } from "../src/content/editorial";
import { newsletterItem, newsletterState } from "../src/content/newsletter";

const NOW = Date.parse("2026-12-04T12:00:00Z");

describe("cicero content", () => {
  it("a publication carries its caption, its video and the Facebook link", () => {
    const item = publicationItem(
      "brand-a",
      "p.json",
      { status: "published", provider_post_id: "123", caption: "Hello", published_at: "2026-12-04T14:06:25.996776+00:00", instagram: { error: "media rejected" } },
      { video: "social/renders/r1/post.mp4", subject: "On camera" },
      "https://media.example/cicero-media",
    );
    expect(ContentItem.parse(item)).toMatchObject({
      state: "published",
      body: "Hello",
      mediaKind: "video",
      mediaUrl: "https://media.example/cicero-media/brand-a/social/renders/r1/post.mp4",
      linkUrl: "https://www.facebook.com/123",
    });
    expect(item.notes).toContain("Instagram did not take it: media rejected");
  });

  it("a made post is ready, with its first frame", () => {
    const item = madePostItem("brand-a", "2026-12-04-a-post", {
      status: "made",
      createdAt: "2026-12-04T22:59:17.384Z",
      final: { caption: "Text" },
      renders: [{ index: 2, url: "https://m/2.png" }, { index: 1, url: "https://m/1.png" }],
    });
    expect(ContentItem.parse(item)).toMatchObject({ state: "ready", mediaUrl: "https://m/1.png", body: "Text" });
  });
});

describe("editorial content", () => {
  const post = (state: string, format = "social") => ({
    id: "p1",
    tenant: "t",
    state,
    brief: JSON.stringify({ format, locales: ["en", "es"] }),
    error: "",
    created_at: "2026-12-01T00:00:00+00:00",
    updated_at: "2026-12-02T00:00:00.123456+00:00",
  });

  it("maps gate states to what a person sees", () => {
    expect(editorialState("held", "social")).toBe("needs_you");
    expect(editorialState("ready", "social")).toBe("approved");
    expect(editorialState("ready", "article")).toBe("ready");
    expect(editorialState("awaiting_approval", "article")).toBe("needs_you");
    expect(editorialState("cancelled", "social")).toBeNull();
    expect(editorialState("expired", "social")).toBe("expired");
  });

  it("a held post says why, in the gate's words", () => {
    const item = editorialItem(post("held"), { social: { headline: "H", caption: "C" } }, [], "FACT_UNSUPPORTED: 89%");
    expect(ContentItem.parse(item!)).toMatchObject({ state: "needs_you", title: "H", body: "C" });
    expect(item!.reason).toContain("FACT_UNSUPPORTED: 89%");
  });

  it("an article awaiting approval is the owner's decision, with the exact artifact hash and revision", () => {
    const item = editorialItem(
      {
        ...post("awaiting_approval", "article"),
        brief: JSON.stringify({ format: "article", locales: ["en", "es"], policy: { publish: true } }),
      },
      { title: "T", dek: "D" },
      [],
      null,
      { contentHash: "sha256:abc", revision: 4 },
    );
    expect(ContentItem.parse(item!)).toMatchObject({
      state: "needs_you",
      kind: "article",
      lane: "articles",
      contentHash: "sha256:abc",
      contentRevision: 4,
      contentPublish: true,
      reason: "Written and verified; waiting for approval before it is published.",
    });
  });

  it("a non-publish article waiting for approval records its own policy fact", () => {
    const nonPublishing = {
      ...post("awaiting_approval", "article"),
      brief: JSON.stringify({ format: "article", locales: ["en"], policy: { publish: false } }),
    };
    const item = editorialItem(nonPublishing, { title: "T", dek: "D" }, [], null, {
      contentHash: "sha256:abc",
      revision: 4,
    });
    expect(ContentItem.parse(item!)).toMatchObject({
      state: "needs_you",
      contentHash: "sha256:abc",
      contentPublish: false,
    });
  });

  it("an approved non-publish article that is ready is no longer waiting for a person", () => {
    const item = editorialItem(
      { ...post("ready", "article"), brief: JSON.stringify({ format: "article", locales: ["en"], policy: { publish: false } }) },
      { title: "T", dek: "D" },
      [],
      null,
      { contentHash: "sha256:abc", revision: 4 },
    );
    expect(ContentItem.parse(item!)).toMatchObject({
      state: "ready",
      reason: null,
      contentPublish: false,
    });
  });

  it("a held post with no artifact hash still records its revision, and never invents a hash", () => {
    const item = editorialItem(
      post("held"),
      { social: { headline: "H", caption: "C" } },
      [],
      "FACT_UNSUPPORTED: 89%",
      { contentHash: "", revision: 1 },
    );
    expect(ContentItem.parse(item!)).toMatchObject({ state: "needs_you", contentHash: null, contentRevision: 1 });
  });

  it("a published article links its newest URL and counts the replaced ones", () => {
    const item = editorialItem(post("published", "article"), { title: "T", dek: "D" }, [
      { post_id: "p1", locale: "en", url: "https://x.com/post/old", at: "2026-12-01T20:00:00+00:00" },
      { post_id: "p1", locale: "en", url: "https://x.com/post/new", at: "2026-12-01T23:00:00+00:00" },
      { post_id: "p1", locale: "es", url: "https://x.com/es/post/nuevo", at: "2026-12-01T23:05:00+00:00" },
      { post_id: "p1", locale: "en", url: "file:///tmp/x.md", at: "2026-12-02T00:00:00+00:00" },
    ], null);
    expect(ContentItem.parse(item!)).toMatchObject({ state: "published", linkUrl: "https://x.com/post/new", kind: "article" });
    expect(item!.notes).toEqual(["es: https://x.com/es/post/nuevo", "1 earlier URL(s) for this post were replaced"]);
  });
});

describe("newsletter content", () => {
  const row = (created: string) => ({ newsletter_id: "newsletter-2026-11-30-b", hubspot_email_id: "99", status: "VERIFIED", last_error: null, created_at: created });

  it("an unsent draft of this week needs a person; after the week it was never sent", () => {
    expect(newsletterState(row("2026-12-01T00:00:00Z"), { state: "DRAFT" }, NOW)).toBe("needs_you");
    expect(newsletterState(row("2026-11-20T00:00:00Z"), { state: "DRAFT" }, NOW)).toBe("unsent");
    expect(
      newsletterState(row("2026-11-20T00:00:00Z"), { state: "PUBLISHED", isPublished: true, publishedAt: "2026-11-21T10:00:00Z" }, NOW),
    ).toBe("published");
  });

  it("only HubSpot's PUBLISHED state with a publish date counts as sent, never a schedule or draft", () => {
    expect(newsletterState(row("2026-12-01T00:00:00Z"), { state: "SCHEDULED", isPublished: false }, NOW)).toBe("needs_you");
    expect(newsletterState(row("2026-12-01T00:00:00Z"), { state: "PUBLISHED", isPublished: false }, NOW)).toBe("needs_you");
    expect(newsletterState(row("2026-12-01T00:00:00Z"), { state: "PUBLISHED", isPublished: true }, NOW)).toBe("needs_you");
  });

  it("shows the subject and where to send it from", () => {
    const item = newsletterItem(row("2026-12-01T00:00:00Z"), { subject: "The discount and the defect", state: "DRAFT" },
      [{ newsletter_id: "newsletter-2026-11-30-b", kind: "listing", item_id: "selva" }], "555", NOW);
    expect(ContentItem.parse(item!)).toMatchObject({
      title: "The discount and the defect",
      actionUrl: "https://app.hubspot.com/email/555/edit/99/content",
      notes: ["Listing featured: selva"],
    });
    expect(item!.reason).toContain("option B");
  });

  it("carries the draft id, updated-at, week group and preview text the owner card binds to", () => {
    const item = newsletterItem(
      { newsletter_id: "newsletter-2026-12-28-a", hubspot_email_id: "231594253901", status: "VERIFIED", last_error: null, created_at: "2026-12-28T14:01:08Z" },
      {
        id: "231594253901",
        subject: "Tulum's 48% correction",
        name: "Newsletter — December 28, 2026 · Option A",
        state: "DRAFT",
        isPublished: false,
        updatedAt: "2026-12-28T14:01:10.345Z",
        content: { widgets: { preview_text: { body: { value: "Prices fell, rents fell with them." } } } },
      },
      [],
      "555",
      NOW,
    );
    expect(ContentItem.parse(item!)).toMatchObject({
      externalId: "231594253901",
      externalUpdatedAt: "2026-12-28T14:01:10.345Z",
      groupKey: "newsletter-2026-12-28",
      previewText: "Prices fell, rents fell with them.",
      publishedAt: null,
      state: "needs_you",
    });
  });

  it("a published readback carries its publish time and the same draft identity", () => {
    const item = newsletterItem(
      { newsletter_id: "newsletter-2026-12-21-b", hubspot_email_id: "231107908875", status: "VERIFIED", last_error: null, created_at: "2026-12-21T14:01:28Z" },
      {
        id: "231107908875",
        subject: "In Tulum, the discount is not the point",
        state: "PUBLISHED",
        isPublished: true,
        publishedAt: "2026-12-22T22:35:23.589Z",
        updatedAt: "2026-12-22T22:38:07.686Z",
      },
      [],
      "555",
      NOW,
    );
    expect(ContentItem.parse(item!)).toMatchObject({
      state: "published",
      externalId: "231107908875",
      publishedAt: "2026-12-22T22:35:23.589Z",
      groupKey: "newsletter-2026-12-21",
    });
  });
});
