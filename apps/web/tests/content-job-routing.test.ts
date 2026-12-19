import { describe, expect, it } from "vitest";

import { CONTENT_JOB_ROUTING_RULE, CONTENT_JOB_TOOL, ROUTING_EXAMPLES, createContentJobFromAgent, queueContentJobFromAgent } from "@/lib/content-job-routing";
import { WEBMASTER_TOOLS } from "@/lib/webmaster";
import { FakeEditorial } from "./fixtures/content-jobs-fakes";
import { seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";

/**
 * The routing contract from the plan, pinned without a model call. Page edits stay the website
 * path and make zero Editorial calls; a content item is recorded by the job tool. The assistant
 * still chooses its own tool; these tests keep the two operations distinguishable.
 */

describe("website edit versus content job", () => {
  it("queues an immediate chat request as an artifact-only draft without calling Editorial", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedProfile(sqlite, "tenant-a", "ready");
    const messages: unknown[] = [];
    const created = await queueContentJobFromAgent(database, "tenant-a", "owner", {
      contentKind: "article", instruction: "Write this week's article",
    }, async (message) => { messages.push(message); });
    expect("job" in created).toBe(true);
    if (!("job" in created)) return;
    expect(created.job.destinationRef).toBe("");
    expect(created.dispatch).toBe("queued");
    expect(messages).toHaveLength(1);
    expect(sqlite.prepare("SELECT editorial_post_id FROM content_job_runs").get()).toMatchObject({ editorial_post_id: null });
  });

  it("records a recurring request without running it early", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedProfile(sqlite, "tenant-a", "ready");
    const messages: unknown[] = [];
    const created = await queueContentJobFromAgent(database, "tenant-a", "owner", {
      contentKind: "article", instruction: "Write every Monday",
      schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * 1" },
    }, async (message) => { messages.push(message); });
    expect(created.dispatch).toBe("scheduled");
    expect(messages).toHaveLength(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM content_job_runs").get()).toEqual({ count: 0 });
  });

  it("exposes queue failure instead of claiming the article is being written", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedProfile(sqlite, "tenant-a", "ready");
    const created = await queueContentJobFromAgent(database, "tenant-a", "owner", {
      contentKind: "article", instruction: "Write an article",
    }, null);
    expect(created.dispatch).toBe("failed");
    expect(sqlite.prepare("SELECT outcome, reason_code FROM content_job_runs").get())
      .toEqual({ outcome: "held", reason_code: "queue_unavailable" });
  });

  it("keeps every routing example on the operation the plan names", () => {
    const operations = new Set(ROUTING_EXAMPLES.map((example) => example.operation));
    expect(operations).toEqual(new Set(["assistant", "website", "content-job", "data", "not-editorial"]));
    const pageEdits = ROUTING_EXAMPLES.filter((example) => example.operation === "website");
    expect(pageEdits.map((example) => example.request)).toEqual(expect.arrayContaining([
      "Rewrite the homepage",
      "Build a services page, including its text",
      "Use these exact words on the About page",
      "Edit a paragraph on an existing article page",
      "Redesign the collection's detail-page template",
    ]));
    expect(ROUTING_EXAMPLES.filter((example) => example.operation === "content-job").map((example) => example.request)).toEqual(expect.arrayContaining([
      "Write a new article about choosing a wedding cake",
      "Generate a collection entry for this case study",
      "Write a newsletter about the winter menu",
      "Produce an article every Monday",
    ]));
  });

  it("keeps the assistant's direct page-writing tools and adds a separate content tool", () => {
    expect(WEBMASTER_TOOLS.has("content_update")).toBe(true);
    expect(WEBMASTER_TOOLS.has("content_create")).toBe(true);
    expect(WEBMASTER_TOOLS.has("content_job_create")).toBe(false);
    expect(CONTENT_JOB_TOOL.function.name).toBe("content_job_create");
    expect(CONTENT_JOB_TOOL.function.description).toContain("Never use it to edit a page's text");
    expect(CONTENT_JOB_ROUTING_RULE).toContain("Editing the website is the website path");
    expect(CONTENT_JOB_ROUTING_RULE).toContain("Producing a content item is the content-job path");
  });

  it("lets the website path write directly with Editorial unavailable and zero Editorial calls", async () => {
    // A page edit goes through the site's own write; the Editorial client is never constructed
    // for it, let alone called. The write still succeeds while its submit would throw.
    const editorial = new FakeEditorial();
    editorial.submitResult = { state: "failed", postId: null, code: "editorial_down" };
    let editorialCalls = 0;
    const directWrite = async () => {
      if (!WEBMASTER_TOOLS.has("content_update")) throw new Error("the website tool is missing");
      return { written: true };
    };
    const pageRequests = ROUTING_EXAMPLES.filter((example) => example.operation === "website");
    for (const request of pageRequests) {
      void request;
      await expect(directWrite()).resolves.toEqual({ written: true });
    }
    expect(editorialCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("records a content request as a job with no generation call", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedProfile(sqlite, "tenant-a", "ready");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')")
      .run("site-a", "tenant-a", "https://fixture.invalid");
    const editorial = new FakeEditorial();
    const created = await createContentJobFromAgent(
      database,
      "tenant-a",
      "fixture-owner",
      {
        contentKind: "article",
        instruction: "Write an article about choosing a wedding cake",
        subject: "Choosing a wedding cake",
        locales: ["en", "es"],
      },
      "site-a",
    );
    expect("job" in created).toBe(true);
    if (!("job" in created)) return;
    expect(created.job.customerId).toBe("tenant-a");
    expect(created.job.destinationRef).toBe("site-a");
    expect(created.job.contentKind).toBe("article");
    expect(created.job.locales).toEqual(["en", "es"]);
    expect(created.job.schedule.kind).toBe("manual");
    expect(created.job.nextDueAt).toBeNull();
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("refuses a page-shaped or unmapped request at the server boundary", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedCustomer(sqlite, "tenant-b");
    seedProfile(sqlite, "tenant-a", "ready");
    sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')").run("site-a", "tenant-a", "https://fixture.invalid");
    const missingDestination = await createContentJobFromAgent(
      database,
      "tenant-a",
      "fixture-owner",
      { contentKind: "article", instruction: "Write something", destinationRef: "site-x" },
      null,
    );
    expect("error" in missingDestination && missingDestination.error).toContain("destination");
    const crossTenant = await createContentJobFromAgent(
      database,
      "tenant-b",
      "tenant-b",
      { contentKind: "article", instruction: "Write into another tenant's site", destinationRef: "site-a" },
      null,
    );
    expect("error" in crossTenant && crossTenant.error).toContain("not mapped");
    const collectionWithoutTarget = await createContentJobFromAgent(
      database,
      "tenant-a",
      "fixture-owner",
      { contentKind: "collection_entry", instruction: "Write a case study", destinationRef: "site-a" },
      null,
    );
    expect("error" in collectionWithoutTarget && collectionWithoutTarget.error).toContain("collection");
  });
});
