import { describe, expect, it } from "vitest";

import { jobRun } from "../src/sources/crawlseo-jobs";

const base = {
  id: "job-1",
  projectId: "cmproject",
  siteId: "cmsite",
  kind: "CRAWL",
  status: "COMPLETED",
  lastErrorCode: null,
  attempts: 1,
  createdAt: "2026-12-23T00:00:00Z",
  updatedAt: "2026-12-23T00:05:00Z",
};

describe("CrawlSEO job runs", () => {
  it("names the customer by the platform id CrawlSEO stores on the project", () => {
    expect(jobRun({ ...base, externalProjectId: "platform:cust-1", siteRef: "site-1" }).customerKey).toEqual({
      system: "customer",
      value: "cust-1",
    });
  });

  it("keeps CrawlSEO's own ids for a project the platform did not register", () => {
    expect(jobRun({ ...base, externalProjectId: null }).customerKey).toEqual({ system: "crawlseo_project", value: "cmproject" });
    expect(jobRun({ ...base, externalProjectId: "other:x", projectId: null }).customerKey).toEqual({
      system: "crawlseo_site",
      value: "cmsite",
    });
  });
});
