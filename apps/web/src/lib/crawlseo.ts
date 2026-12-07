import type { WorkBrief } from "@platform/contracts/brief";

/**
 * The CrawlSEO client. Read-only, over the internal platform endpoints, with one bearer
 * token. Nothing is cached across requests: a stale brief is exactly the failure the
 * platform is supposed to make visible, not reproduce.
 */

import { setting } from "./env";

const TIMEOUT_MS = 10_000;

export type OpportunityRow = {
  id: string;
  title: string;
  status: string;
  type: string | null;
  pageUrl: string | null;
  newPage: boolean | null;
  action: string | null;
  successMeasure: string | null;
  decisionReady: boolean;
};

export type OpportunityList = { total: number; items: OpportunityRow[]; nextCursor: string | null };

export class CrawlSeoNotConfigured extends Error {}

async function config(): Promise<{ base: string; token: string }> {
  const base = (await setting("CRAWLSEO_URL"))?.replace(/\/$/, "");
  const token = await setting("PLATFORM_INTERNAL_TOKEN");
  if (!base || !token) throw new CrawlSeoNotConfigured("CRAWLSEO_URL or PLATFORM_INTERNAL_TOKEN is not configured");
  return { base, token };
}

async function get<T>(path: string): Promise<T> {
  return crawlseoGet<T>(path);
}

/** One authenticated read of the platform API. Shared with the research adapter (lib/research.ts). */
export async function crawlseoGet<T>(path: string): Promise<T> {
  const { base, token } = await config();
  const response = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`CrawlSEO ${path} returned ${response.status}`);
  return (await response.json()) as T;
}

/** One authenticated write to the platform API (the owner's ratings). Same token, same host. */
export async function crawlseoPost<T>(path: string, body: unknown): Promise<T> {
  const { base, token } = await config();
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`CrawlSEO ${path} returned ${response.status}`);
  return (await response.json()) as T;
}

export async function listOpportunities(
  projectId: string,
  filter: { cursor?: string; limit?: number; status?: string } = {},
): Promise<OpportunityList> {
  const query = new URLSearchParams();
  if (filter.status) query.set("status", filter.status);
  if (filter.cursor) query.set("cursor", filter.cursor);
  query.set("limit", String(filter.limit ?? 25));
  return get<OpportunityList>(
    `/api/internal/platform/projects/${encodeURIComponent(projectId)}/opportunities?${query.toString()}`,
  );
}

export async function readBrief(projectId: string, opportunityId: string): Promise<WorkBrief> {
  return get<WorkBrief>(
    `/api/internal/platform/projects/${encodeURIComponent(projectId)}/opportunities/${encodeURIComponent(opportunityId)}/brief`,
  );
}

export type SiteContext = {
  siteId: string;
  domain: string;
  language: string | null;
  country: string | null;
  audience: string | null;
  topics: unknown;
  services: unknown;
  competitors: unknown;
  brandVoice: unknown;
  updatedAt: string | null;
};

export async function readSiteContext(siteId: string): Promise<SiteContext> {
  return get<SiteContext>(`/api/internal/platform/sites/${encodeURIComponent(siteId)}/context`);
}

export function platformOf(bindings: { system: string; value: string }[]): "wix" | "payload_helloada" | "wordpress" | "webflow" | "repo" | "unknown" {
  const platform = bindings.find((binding) => binding.system === "platform")?.value;
  if (platform === "wix" || platform === "payload_helloada" || platform === "wordpress" || platform === "webflow" || platform === "repo") {
    return platform;
  }
  return "unknown";
}

export async function crawlseoConfigured(): Promise<boolean> {
  return Boolean((await setting("CRAWLSEO_URL")) && (await setting("PLATFORM_INTERNAL_TOKEN")));
}
