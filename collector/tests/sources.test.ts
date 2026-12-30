import { describe, expect, it } from "vitest";

import { draftRun } from "../src/sources/newsletter";
import { jobRun } from "../src/sources/crawlseo-jobs";
import { postRun } from "../src/sources/editorial";
import { reportRun } from "../src/sources/article-report";

describe("newsletter drafts", () => {
  it("treats a verified draft as waiting for a person, not as success", () => {
    const run = draftRun(
      {
        newsletter_id: "newsletter-2026-11-04-a",
        hubspot_email_id: "123",
        master_email_id: "m",
        status: "VERIFIED",
        attempts: 1,
        last_error: null,
        created_at: "2026-11-04T09:00:00Z",
        updated_at: "2026-11-04T09:05:00Z",
      },
      "21881116",
    );
    expect(run.status).toBe("waiting_human");
    expect(run.artifacts?.[0]?.url).toContain("app.hubspot.com/email/21881116/edit/123");
  });

  it("keeps a failure's reason", () => {
    const run = draftRun(
      {
        newsletter_id: "n",
        hubspot_email_id: null,
        master_email_id: "m",
        status: "FAILED",
        attempts: 2,
        last_error: "HubSpot refused the draft",
        created_at: "2026-11-04T09:00:00Z",
        updated_at: "2026-11-04T09:05:00Z",
      },
      "1",
    );
    expect(run.status).toBe("failed");
    expect(run.errorDetail).toBe("HubSpot refused the draft");
  });
});

describe("crawlseo jobs", () => {
  it("carries an enum value the client does not know as text, not as a crash", () => {
    const run = jobRun({
      id: "job_1",
      projectId: "p1",
      siteId: "s1",
      kind: "BUNDLE",
      status: "COMPLETED",
      lastErrorCode: null,
      attempts: 1,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:10:00Z",
    });
    expect(run.stage).toBe("bundle");
    expect(run.status).toBe("succeeded");
    expect(run.customerKey).toEqual({ system: "crawlseo_project", value: "p1" });
  });
});

describe("editorial posts", () => {
  const base = {
    id: "post_1",
    tenant: "susimacdonald",
    state: "drafting",
    brief: JSON.stringify({ format: "article", topic: { primary_keyword: "fideicomiso" } }),
    error: "",
    idempotency_key: "susi-2026-W49-editorial",
    created_at: "2026-12-01T16:24:00Z",
    updated_at: "2026-12-01T20:15:00Z",
  };

  it("marks a post that stopped updating as stalled, not running", () => {
    const now = Date.parse("2026-12-04T00:00:00Z");
    const run = postRun(base, now);
    expect(run.status).toBe("stalled");
    expect(run.lane).toBe("articles");
    expect(run.stage).toBe("editorial");
    expect(run.customerKey.value).toBe("susimacdonald");
  });

  it("carries editorial's own last error on a failed post", () => {
    const run = postRun({ ...base, state: "failed", error: "writer returned no JSON object" });
    expect(run.status).toBe("failed");
    expect(run.errorDetail).toBe("writer returned no JSON object");
  });

  it("treats a social or article post that is ready as a finished gate run", () => {
    const social = postRun({ ...base, state: "ready", brief: JSON.stringify({ format: "social" }) });
    const article = postRun({ ...base, state: "ready" });
    expect(social.status).toBe("succeeded");
    expect(social.lane).toBe("social");
    expect(social.stage).toBe("gate");
    expect(article.status).toBe("succeeded");
    expect(article.lane).toBe("articles");
    expect(article.stage).toBe("editorial");
  });
});

describe("article report", () => {
  it("records a success whose URLs are artifacts, leaving the live check to the collector", () => {
    const run = reportRun(
      {
        completed_at: "2026-12-01T20:02:51Z",
        completion_status: "success",
        state: "published",
        editorial_outcome: "published",
        post_id: "post_8482",
        receipts: [
          { locale: "en", url: "https://www.example.com/post/a", external_id: "e1" },
          { locale: "es", url: "https://www.example.com/es/post/a", external_id: "e2" },
        ],
      },
      { system: "editorial_tenant", value: "susimacdonald" },
    );
    expect(run.status).toBe("succeeded");
    expect(run.artifacts).toHaveLength(2);
    expect(run.artifacts?.[0]?.label).toBe("en");
  });

  it("reports a report with no post id as unknown rather than as a success", () => {
    const run = reportRun({ completed_at: "2026-12-01T20:02:51Z", completion_status: "success" }, { system: "x", value: "y" });
    expect(run.status).toBe("unknown");
    expect(run.raw).toContain("completed_at");
  });
});
