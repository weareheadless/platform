import type { RunDraft, RunInput } from "@platform/contracts/ingest";

import type { Source } from "../index.helpers";
import { iso } from "../time";

type Job = {
  id: string;
  projectId: string | null;
  siteId: string | null;
  externalProjectId?: string | null;
  siteRef?: string | null;
  kind: string;
  status: string;
  lastErrorCode: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
};

type JobPage = { items: Job[]; nextCursor: string | null };

const STATUS: Record<string, RunInput["status"]> = {
  PENDING: "running",
  RUNNING: "running",
  COMPLETED: "succeeded",
  FAILED: "failed",
  CANCELLED: "skipped",
};

export function jobRun(job: Job): RunDraft {
  const status = STATUS[job.status] ?? "unknown";
  const final = job.status === "COMPLETED" || job.status === "FAILED" || job.status === "CANCELLED";
  return {
    sourceRef: job.id,
    lane: "website",
    // CrawlSEO returns the platform's own name for the job's project, `platform:<customerId>`;
    // a job of a project the platform did not register keeps CrawlSEO's id and stays unmapped.
    customerKey: job.externalProjectId?.startsWith("platform:")
      ? { system: "customer", value: job.externalProjectId.slice("platform:".length) }
      : job.projectId
        ? { system: "crawlseo_project", value: job.projectId }
        : { system: "crawlseo_site", value: job.siteId ?? "unknown" },
    // The kind is carried as text: the live DB holds enum values this client does not know.
    stage: job.kind.toLowerCase().slice(0, 60),
    status,
    startedAt: iso(job.createdAt),
    finishedAt: final ? iso(job.updatedAt) : null,
    trigger: "schedule",
    summary: job.attempts > 1 ? `${job.kind} (${job.attempts} attempts)` : job.kind,
    ...(job.lastErrorCode ? { errorCode: job.lastErrorCode.slice(0, 100) } : {}),
    ...(status === "unknown" ? { raw: JSON.stringify(job).slice(0, 20000) } : {}),
  };
}

export function crawlseoJobsSource(baseUrl: string, token: string): Source {
  return {
    name: "crawlseo:jobs",
    async collect(since: Date): Promise<RunDraft[]> {
      if (!baseUrl || !token) return [];
      const runs: RunDraft[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ since: since.toISOString(), limit: "500" });
        if (cursor) query.set("cursor", cursor);
        const response = await fetch(`${baseUrl}/api/internal/platform/jobs?${query.toString()}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`CrawlSEO jobs returned ${response.status}`);
        const page = (await response.json()) as JobPage;
        runs.push(...page.items.map(jobRun));
        cursor = page.nextCursor;
      } while (cursor);
      return runs;
    },
  };
}
