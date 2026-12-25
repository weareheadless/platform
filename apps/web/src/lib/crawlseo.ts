import type { WorkBrief } from "@platform/contracts/brief";

/**
 * The CrawlSEO client. Read-only, over the internal platform endpoints, with one bearer
 * token. Answers are reused for a minute because several readers on one page ask for the
 * same board, and a short outage serves the last measured answer rather than an error page.
 */

import { cached } from "./cache";
import { setting } from "./env";

// CrawlSEO answers a board in about a quarter of a second. Five seconds is generous enough for
// a cold page and short enough that a stalled service fails while the owner is still reading,
// instead of holding the page for thirty seconds behind a Worker that then gets killed.
const TIMEOUT_MS = 5_000;

/** A day of an answer that is only ever measured facts, not state that changes on a click. */
const STALE_BOARD = 6 * 60 * 60;
const STALE_BRIEF = 60 * 60;
const STALE_PROFILE = 24 * 60 * 60;
const STALE_ANALYTICS = 12 * 60 * 60;

/**
 * The strongest measured query behind a row, from CrawlSEO's stored Search Console rows.
 * It is the fact the word "Measured" stands for: one query, its impressions, clicks and
 * impression-weighted position over the board's window.
 */
export type OpportunityEvidence = {
  query: string;
  impressions: number;
  clicks: number;
  position: number | null;
  windowDays: number;
};

export type OpportunityRow = {
  id: string;
  title: string;
  /** The finding in two sentences: what the numbers say and what it means. */
  summary?: string | null;
  status: string;
  type: string | null;
  pageUrl: string | null;
  newPage: boolean | null;
  action: string | null;
  successMeasure: string | null;
  decisionReady: boolean;
  /** How the finding was reached: measured, estimated, technical or hypothesis. */
  evidenceClass?: string | null;
  /** The detector's own strength number; shown as context, never as a promise. */
  score?: number | null;
  /** Query strings the finding itself names, in its own words. */
  queries?: string[];
  /** The measured query behind the row, or null when nothing was measured. */
  evidence?: OpportunityEvidence | null;
  firstDetectedAt?: string | null;
  updatedAt?: string | null;
  /** An accepted monthly initiative is one item with one outcome across its pages. */
  initiativeId?: string | null;
  outcome?: string | null;
  pages?: string[] | null;
  doneWhen?: string | null;
  reviewDate?: string | null;
  editorialRules?: string[] | null;
  attachedCards?: Array<{ id: string; title?: string | null; status?: string | null; type?: string | null }> | null;
  size?: string | null;
  priority?: string | null;
};

/**
 * The project's whole board in numbers, beside the page that was asked for: "42 new, 827 set
 * aside" is the project, `total` is what this request matched. Older CrawlSEO builds do not
 * send it, so everything that reads it has to say what it shows without it.
 */
export type OpportunityCounts = {
  total: number;
  ready: number;
  byStatus: Record<string, number>;
  byClass: Record<string, number>;
  byType: Record<string, number>;
};

export type OpportunityList = {
  total: number;
  items: OpportunityRow[];
  nextCursor: string | null;
  counts?: OpportunityCounts;
};

export class CrawlSeoNotConfigured extends Error {}

/**
 * CrawlSEO answered, and said no.
 *
 * The difference matters to the owner: a 409 ("an active connector binding is required") or a
 * 404 is a state of the connection, and reloading changes nothing; a 5xx or a timeout is the
 * other end having a bad moment. Reporting both as "could not be read, try again" sent one
 * owner back to a page that could never load.
 */
export class CrawlSeoHttpError extends Error {
  constructor(readonly status: number, readonly path: string, readonly detail = "") {
    super(`CrawlSEO ${path} returned ${status}${detail ? `: ${detail}` : ""}`);
  }

  /** The other end understood the request and refused it: a retry changes nothing. */
  get refused(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

/**
 * A refusal, with what the other end said.
 *
 * `crawlseoPost` throws a plain Error whose message is enough for a sync notice. A document write
 * needs more than that: a 409 carries the revision it saw, and rebasing onto it is the difference
 * between publishing the owner's change and reporting a conflict the owner cannot act on.
 */
export class CrawlSeoRefusal extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly currentRevision: number | null;

  constructor(status: number, path: string, detail: string, code: string | null, currentRevision: number | null) {
    super(`CrawlSEO ${path} returned ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "CrawlSeoRefusal";
    this.status = status;
    this.code = code;
    this.currentRevision = currentRevision;
  }
}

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
export async function crawlseoGet<T>(path: string, timeoutMs: number = TIMEOUT_MS): Promise<T> {
  const { base, token } = await config();
  const response = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!response.ok) throw new CrawlSeoHttpError(response.status, path);
  return (await response.json()) as T;
}

/**
 * One authenticated write to the platform API (the owner's ratings and profile context). Same
 * token, same host. The timeout defaults to the read timeout; a caller with a known slower write
 * (profile context sync) can pass a longer one without changing every other write.
 */
export async function crawlseoPost<T>(path: string, body: unknown, timeoutMs: number = TIMEOUT_MS): Promise<T> {
  const { base, token } = await config();
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!response.ok) {
    // The refusal's own words, so the owner's sync state can say what the other end objected
    // to instead of only "returned 400".
    const detail = await response
      .json()
      .then((body: unknown) => (body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : ""))
      .catch(() => "");
    throw new Error(`CrawlSEO ${path} returned ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  return (await response.json()) as T;
}

/**
 * One authenticated write with a credential the caller supplies.
 *
 * The document routes are not on the platform bearer: CrawlSEO issues a `cseo_` token per project,
 * scoped to that project and workspace. Same host, different identity, so it is a separate
 * function rather than a third parameter on `crawlseoPost`. The timeout defaults to the read
 * timeout; owner knowledge writes pass a longer one because a document revision can take longer.
 */
export async function crawlseoServicePost<T>(
  path: string,
  body: unknown,
  token: string,
  timeoutMs: number = TIMEOUT_MS,
): Promise<T> {
  const { base } = await config();
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (response.ok) return (await response.json()) as T;
  // The refusal keeps its own code and, for a revision precondition, the revision it saw.
  const refusal = (await response.json().catch(() => null)) as
    | { error?: unknown; message?: unknown; code?: unknown; currentRevision?: unknown }
    | null;
  const detail =
    refusal && typeof refusal.error === "string"
      ? refusal.error.slice(0, 300)
      : refusal && typeof refusal.message === "string"
        ? refusal.message.slice(0, 300)
        : "";
  const code = refusal && typeof refusal.code === "string" ? refusal.code : null;
  const currentRevision = refusal && typeof refusal.currentRevision === "number" ? refusal.currentRevision : null;
  throw new CrawlSeoRefusal(response.status, path, detail, code, currentRevision);
}

/**
 * One authenticated read with a credential the caller supplies.
 *
 * The counterpart of `crawlseoServicePost` for the document GET: the `cseo_` token is the project's
 * own, so this read needs neither the platform bearer nor any other setting. A refusal is the same
 * `CrawlSeoRefusal` a write throws, which is what lets a caller answer with one stable code instead
 * of relaying the other end's body.
 */
export async function crawlseoServiceGet<T>(path: string, token: string): Promise<T> {
  const base = (await setting("CRAWLSEO_URL"))?.replace(/\/$/, "");
  if (!base) throw new CrawlSeoNotConfigured("CRAWLSEO_URL is not configured");

  // A network failure is left to throw as it is: it is not a refusal, and the caller has to be able
  // to tell "CrawlSEO said no" from "CrawlSEO did not answer". The token is in the header, never in
  // the path or the error.
  const response = await fetch(`${base}${path}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/json", "cache-control": "no-store" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });

  const raw = await response.text();
  if (!response.ok) {
    const refusal = (() => {
      try {
        return JSON.parse(raw) as { error?: unknown; message?: unknown; code?: unknown; currentRevision?: unknown };
      } catch {
        return null;
      }
    })();
    const detail =
      refusal && typeof refusal.error === "string"
        ? refusal.error.slice(0, 300)
        : refusal && typeof refusal.message === "string"
          ? refusal.message.slice(0, 300)
          : "";
    const code = refusal && typeof refusal.code === "string" ? refusal.code : null;
    const currentRevision = refusal && typeof refusal.currentRevision === "number" ? refusal.currentRevision : null;
    throw new CrawlSeoRefusal(response.status, path, detail, code, currentRevision);
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new CrawlSeoRefusal(502, path, "the response was not JSON", "BAD_RESPONSE", null);
  }
}

export async function listOpportunities(
  projectId: string,
  filter: { cursor?: string; limit?: number; status?: string; type?: string; ready?: boolean; open?: boolean } = {},
): Promise<OpportunityList> {
  const query = new URLSearchParams();
  if (filter.status) query.set("status", filter.status);
  if (filter.type) query.set("type", filter.type);
  if (filter.ready) query.set("ready", "1");
  if (filter.open) query.set("open", "1");
  if (filter.cursor) query.set("cursor", filter.cursor);
  query.set("limit", String(filter.limit ?? 25));
  const path = `/api/internal/platform/projects/${encodeURIComponent(projectId)}/opportunities?${query.toString()}`;
  // The board is the same answer for every reader in a minute: the feed, the SEO tab and the
  // site workspace all ask for it on the way to one screen.
  return cached(`crawlseo:${path}`, 60, () => get<OpportunityList>(path), STALE_BOARD);
}

export async function readBrief(projectId: string, opportunityId: string): Promise<WorkBrief> {
  const path = `/api/internal/platform/projects/${encodeURIComponent(projectId)}/opportunities/${encodeURIComponent(opportunityId)}/brief`;
  // A brief is read once per decision on the feed and again on its own page; it changes when
  // the recommendation is rewritten, which is not within a minute.
  return cached(`crawlseo:${path}`, 60, () => get<WorkBrief>(path), STALE_BRIEF);
}

export type CrawlseoPlanBaseline = {
  value: number | null;
  window: { start: string; end: string } | null;
  source: string;
};

export type CrawlseoPlanDoneCheck = {
  measure: string;
  measureLabel: string;
  doneWhen: string;
  currentValue: number | null;
  baseline: CrawlseoPlanBaseline;
  passes: boolean;
};

export type CrawlseoPlanPageRef = {
  url: string;
  path: string;
  role?: string;
  status?: string;
  job?: string | null;
  reason?: string | null;
  pageType?: string | null;
  title?: string | null;
};

export type CrawlseoPlanItemView = {
  id: string | null;
  key: string;
  hole: string | null;
  source: string;
  segment: string | null;
  segmentName: string | null;
  role: string;
  targetUrl: string | null;
  newPage: boolean;
  jobSlug: string | null;
  pages: CrawlseoPlanPageRef[];
  measure: string;
  measureLabel: string;
  baseline: CrawlseoPlanBaseline;
  currentValue: number | null;
  doneWhen: string;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  demand?: { value: number | null; label: string; source: string };
  urgency?: number;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type CrawlseoPlanCardView = {
  id: string;
  title: string | null;
  summary: string | null;
  type: string;
  status: string;
  placement: string;
  state: string;
  jobSlug: string | null;
  segment: string | null;
  targetUrl: string | null;
  targetPath: string | null;
  actionKind: string;
  step: string | null;
  question: string | null;
  duplicateOf: string | null;
  mergedCardIds: string[];
  flags: string[];
  expiresAt: string | null;
  reasons: string[];
};

export type CrawlseoPlanBoardItem = {
  item: CrawlseoPlanItemView;
  step: string;
  actionType: string;
  ownerAction: string;
  ownerDoneWhen: string;
  ownerMeasureLabel: string;
  doneCheckPlain: string;
  doneCheck: CrawlseoPlanDoneCheck;
  open: boolean;
};

export type CrawlseoPlanBoardStep = {
  key: string;
  title: string;
  actionType: string;
  ownerAction: string;
  open: boolean;
  items: CrawlseoPlanBoardItem[];
};

export type CrawlseoPlanBoardOpportunityGroup = {
  keeper: CrawlseoPlanCardView;
  duplicates: CrawlseoPlanCardView[];
};

export type CrawlseoPlanBoardProgressEntry = {
  key: string;
  title: string;
  state: "done" | "current" | "open";
};

export type CrawlseoPlanBoardTask = {
  key: string;
  cardKey: string;
  planItemId: string | null;
  item: CrawlseoPlanItemView | null;
  jobSlug: string | null;
  segment: string | null;
  step: string;
  stepTitle: string;
  actionType: string;
  lane: "site_agent" | "editorial" | "owner_question";
  state: "proposed" | "approved" | "in_progress" | "waiting_for_owner" | "done" | "dismissed";
  stateLabel: string;
  title: string;
  action: string;
  who: string;
  doneWhen: string;
  progress: string | null;
  question: string | null;
  evidence: CrawlseoPlanBoardOpportunityGroup[];
  pages: CrawlseoPlanPageRef[];
  ownerAction: string;
  ownerDoneWhen: string;
  ownerMeasureLabel: string;
  doneCheckPlain: string;
  doneCheck: CrawlseoPlanDoneCheck | null;
  open: boolean;
  opportunityOnly: boolean;
  opportunityIds: string[];
};

export type CrawlseoPlanBoardCard = {
  key: string;
  kind: "job" | "segment" | "page";
  title: string;
  subtitle: string | null;
  jobSlug: string | null;
  jobStatement: string | null;
  segment: string | null;
  segmentName: string | null;
  role: string | null;
  targetUrl: string | null;
  hubTitle: string | null;
  hubPath: string | null;
  newPage: boolean;
  pagePaths: string[];
  steps: CrawlseoPlanBoardStep[];
  activeStep: CrawlseoPlanBoardStep | null;
  task: CrawlseoPlanBoardTask | null;
  progress: CrawlseoPlanBoardProgressEntry[];
  open: boolean;
  status: "open" | "done" | "closed" | "dismissed" | "mixed";
  items: CrawlseoPlanItemView[];
  thisMonth: boolean;
  thisMonthWhy: string | null;
};

export type CrawlseoPlanBoardSection = {
  segment: string | null;
  segmentName: string | null;
  cards: CrawlseoPlanBoardCard[];
};

export type CrawlseoPlanBoard = {
  reason: string | null;
  reasonCode: string | null;
  cards: CrawlseoPlanBoardCard[];
  sections: CrawlseoPlanBoardSection[];
  thisMonth: CrawlseoPlanBoardCard[];
  rest: CrawlseoPlanBoardCard[];
  finished: CrawlseoPlanBoardCard[];
  outside: CrawlseoPlanItemView[];
  outsideCards: CrawlseoPlanBoardOpportunityGroup[];
  linkCoverage: {
    pagesWithSegments: number;
    complete: number;
    linksNotStored: number;
    linksOutsideCrawl: number;
  };
  meta: unknown;
  storySegments: Array<{ key: string; name: string }>;
  jobs: Array<{
    slug: string;
    name: string;
    statement: string;
    stage: string;
    page: string | null;
    pageTitle: string | null;
    segments: string[];
  }>;
  generatedAt: string;
};

export type CrawlseoPlanBoardResponse = {
  siteId: string;
  domain: string;
  retiredAt: string | null;
  board: CrawlseoPlanBoard;
};

export type CrawlseoPlanDecision = "accepted" | "dismissed";

export type CrawlseoPlanDecisionTarget = {
  itemId?: string | null;
  cardKey?: string | null;
  opportunityIds?: string[];
};

/**
 * The site's plan board, exactly as CrawlSEO ordered and worded it.
 *
 * The plan read can take a few seconds on a large site, so it gets a longer
 * timeout than the board list; the platform never re-ranks or recomputes it.
 */
const PLAN_READ_TIMEOUT_MS = 15_000;

export async function readPlanBoard(siteRef: string): Promise<CrawlseoPlanBoardResponse> {
  const path = `/api/internal/platform/sites/${encodeURIComponent(siteRef)}/plan`;
  return crawlseoGet<CrawlseoPlanBoardResponse>(path, PLAN_READ_TIMEOUT_MS);
}

/** Approve or dismiss one plan task; CrawlSEO owns the decision and creates the work. */
export async function decidePlanItem(
  siteRef: string,
  target: string | CrawlseoPlanDecisionTarget,
  decision: CrawlseoPlanDecision,
  decidedBy: string,
): Promise<{
  ok: true;
  item: { id: string; key: string; status: string; decidedBy: string; decidedAt: string };
  work?: {
    lane: "site_agent" | "editorial" | "owner_question";
    kind: string;
    workId: string | null;
    status: string;
    message: string | null;
    cardsAccepted: number;
  };
}> {
  const path = `/api/internal/platform/sites/${encodeURIComponent(siteRef)}/plan/decide`;
  const selector = typeof target === "string" ? { itemId: target } : target;
  return crawlseoPost(path, { ...selector, decision, decidedBy }, PLAN_READ_TIMEOUT_MS);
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
  const path = `/api/internal/platform/sites/${encodeURIComponent(siteId)}/context`;
  // A site's profile changes when the owner tells us something new, not between two renders.
  return cached(`crawlseo:${path}`, 600, () => get<SiteContext>(path), STALE_PROFILE);
}

export type AnalyticsMetrics = {
  activeUsers?: number;
  newUsers?: number;
  totalUsers?: number;
  sessions?: number;
  engagedSessions?: number;
  engagementRate?: number;
  screenPageViews?: number;
  eventCount?: number;
  averageSessionDuration?: number;
};

export type AnalyticsDay = {
  date: string;
  sessions: number;
  activeUsers: number;
  screenPageViews: number;
  eventCount: number;
  engagedSessions?: number | null;
};

export type SearchRow = {
  query?: string;
  url?: string;
  /** Absent on a ranked row: that row is the whole window, not one day of it. */
  date?: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  page?: string | null;
  device?: string | null;
  country?: string | null;
};

export type SearchTerm = {
  clicks: number;
  impressions: number;
  position: number | null;
};

export type AnalyticsConnection = {
  status: string;
  lastSuccessfulAt: string | null;
  errorCode: string | null;
};

export type SearchAnalytics = {
  schemaVersion: string;
  projectId: string;
  siteId: string;
  requestedPeriod: { startDate: string; endDate: string };
  ga4: {
    status: "available" | "missing" | "invalid";
    propertyId: string | null;
    observedAt: string | null;
    coverage: { startDate: string; endDate: string } | null;
    data: {
      current_week: AnalyticsMetrics;
      previous_week?: AnalyticsMetrics;
      delta_pct?: Partial<Record<keyof AnalyticsMetrics, number | null>>;
      top_pages?: { path: string; views: number }[];
      sources?: { source: string; sessions: number; users: number }[];
      organic_queries?: { query: string; sessions: number; users: number; views: number }[];
    } | null;
    history: {
      coverage: { startDate: string; endDate: string; days: number };
      daily?: AnalyticsDay[];
      pages?: { path: string; views: number; sessions: number }[];
      channels?: { channel: string; sessions: number; users: number; engagementRate: number }[];
      devices?: { device: string; sessions: number; users: number }[];
      countries?: { country: string; sessions: number; users: number }[];
      events?: { event: string; count: number }[];
    } | null;
    connection: AnalyticsConnection;
    latestSync: { status: string; observedAt: string | null; errorCode: string | null };
  };
  gsc: {
    status: "available" | "missing";
    propertyId: string | null;
    observedAt: string | null;
    coverage: { startDate: string; endDate: string } | null;
    /**
     * The window's own sums, over every row it holds. A read older than the rollup carries only
     * the bounded lists below, and a total must never be taken from those.
     */
    totals?: SearchTerm | null;
    daily?: { date: string; clicks: number; impressions: number }[];
    /** The ranking: one row per term over the whole window, bounded to the top of it. */
    queries: SearchRow[];
    pages: SearchRow[];
    devices?: { device: string; clicks: number; impressions: number }[];
    countries?: { country: string; clicks: number; impressions: number }[];
    /** How many terms the window holds, beside how many the list shows. */
    terms?: { queries: { shown: number; total: number }; pages: { shown: number; total: number } };
    connection: AnalyticsConnection;
    latestSync: { status: string; observedAt: string | null; errorCode: string | null };
  };
};

/** Search and on-site measurements for one tenant's CrawlSEO project. */
export async function readAnalytics(
  projectId: string,
  range: { startDate: string; endDate: string },
): Promise<SearchAnalytics> {
  const query = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate });
  const path = `/api/internal/platform/projects/${encodeURIComponent(projectId)}/analytics?${query.toString()}`;
  // Measurements change when a sync finishes, not between two renders.
  return cached(`crawlseo:${path}`, 300, () => get<SearchAnalytics>(path), STALE_ANALYTICS);
}

export function platformOf(bindings: { system: string; value: string }[]): "wix" | "wordpress" | "webflow" | "repo" | "unknown" {
  const platform = bindings.find((binding) => binding.system === "platform")?.value;
  if (platform === "wix" || platform === "wordpress" || platform === "webflow" || platform === "repo") {
    return platform;
  }
  return "unknown";
}

export async function crawlseoConfigured(): Promise<boolean> {
  return Boolean((await setting("CRAWLSEO_URL")) && (await setting("PLATFORM_INTERNAL_TOKEN")));
}

/**
 * Report settled Implement-it work back to CrawlSEO.
 *
 * The platform calls CrawlSEO's thin internal work route with the same platform bearer it
 * uses for reads. The id is either an opportunity id or a monthly initiative id; CrawlSEO
 * resolves which and records the delivery, status and idempotency key.
 */
export type ReportedWork = {
  schemaVersion: "1.0";
  projectId: string;
  siteId: string;
  opportunityId: string;
  executionId: string;
  initiativeId?: string;
  executionIds?: string[];
  cardsReported?: number;
  status: string;
  recorded?: Record<string, unknown>;
};

export type ReportWorkBody = {
  siteId?: string;
  executorId: string;
  workKind: "code_change" | "content" | "configuration" | "external";
  status?: "delivered" | "in_progress";
  note: string;
  deployedUrl?: string;
  commitSha?: string;
  pullRequestUrl?: string;
  idempotencyKey?: string;
};

/** A delivery write can wait on task/baseline creation, so it gets more than the read timeout. */
const REPORT_WORK_TIMEOUT_MS = 15_000;

export async function reportOpportunityWork(
  projectId: string,
  opportunityId: string,
  body: ReportWorkBody,
): Promise<ReportedWork> {
  const path = `/api/internal/platform/projects/${encodeURIComponent(projectId)}/opportunities/${encodeURIComponent(opportunityId)}/work`;
  return crawlseoPost<ReportedWork>(path, body, REPORT_WORK_TIMEOUT_MS);
}

// --- Platform provisioning routes (dashboard caller only) --------------------------------
//
// These call CrawlSEO's own -> platform API on the platform bearer (PLATFORM_INTERNAL_TOKEN,
// resolved through env.ts's Secrets Store accessor), under the same base path as the reads.
// The caller supplies the action.

/** Provisioning writes can wait on workspace/project creation; the read timeout is too tight. */
const PROVISION_TIMEOUT_MS = 15_000;

async function platformRequest<T>(
  method: "PUT" | "DELETE" | "POST",
  path: string,
  body?: unknown,
  timeoutMs: number = PROVISION_TIMEOUT_MS,
): Promise<T> {
  const { base, token } = await config();
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  const raw = await response.text();
  if (!response.ok) {
    let detail = "";
    try {
      const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
      detail =
        parsed && typeof parsed.error === "string"
          ? parsed.error.slice(0, 300)
          : parsed && typeof parsed.message === "string"
            ? parsed.message.slice(0, 300)
            : "";
    } catch {
      // no structured refusal
    }
    throw new CrawlSeoHttpError(response.status, path, detail);
  }
  if (!raw) return undefined as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new CrawlSeoHttpError(502, path, "the response was not JSON");
  }
}

export type PlatformTenantResponse = {
  projectId: string;
  workspaceId: string;
  created: boolean;
  /** True when `adoptProjectId` relabelled an existing project to `platform:<customerId>`. */
  adopted?: boolean;
  credential?: { token: string; prefix?: string; scopes?: string[] };
};

export type PlatformTenantRetired = {
  retired: { project: number; sites: number; credentials: number; grants: number };
};

export type PlatformSiteResponse = {
  siteId: string;
  created: boolean;
  crawlQueued: boolean;
  vitalsQueued: boolean;
};

export type PlatformSiteRetired = { siteId: string; retired: boolean };

export type PlatformGoogleResult = {
  gsc?: { status: "granted" | "refused"; reason?: string };
  ga4?: { status: "granted" | "refused"; reason?: string };
};

export async function putCrawlseoTenant(
  customerId: string,
  body: { name: string; adoptProjectId?: string },
  options: { reissue?: boolean } = {},
): Promise<PlatformTenantResponse> {
  const query = options.reissue ? "?reissue=1" : "";
  return platformRequest<PlatformTenantResponse>("PUT", `/api/internal/platform/tenants/${encodeURIComponent(customerId)}${query}`, body);
}

export type CrawlseoWorkspaceMove = {
  customerId: string;
  projectId: string;
  fromWorkspaceId: string;
  fromWorkspace: string;
  workspaceId: string | null;
  moved: boolean;
  applied: boolean;
};

/**
 * Fleet run: CrawlSEO moves every live `platform:<customerId>` project into its own workspace.
 * Dry run unless `apply`.
 */
export async function separateCrawlseoWorkspaces(apply: boolean): Promise<{
  items: CrawlseoWorkspaceMove[];
  errors: { externalProjectId: string; error: string }[];
}> {
  return platformRequest("POST", `/api/internal/platform/workspaces${apply ? "?apply=1" : ""}`);
}

export async function deleteCrawlseoTenant(customerId: string): Promise<PlatformTenantRetired> {
  return platformRequest<PlatformTenantRetired>("DELETE", `/api/internal/platform/tenants/${encodeURIComponent(customerId)}`);
}

export async function putCrawlseoSite(
  customerId: string,
  siteRef: string,
  body: { url: string; name?: string },
): Promise<PlatformSiteResponse> {
  return platformRequest<PlatformSiteResponse>(
    "PUT",
    `/api/internal/platform/tenants/${encodeURIComponent(customerId)}/sites/${encodeURIComponent(siteRef)}`,
    body,
  );
}

export async function deleteCrawlseoSite(customerId: string, siteRef: string): Promise<PlatformSiteRetired> {
  return platformRequest<PlatformSiteRetired>(
    "DELETE",
    `/api/internal/platform/tenants/${encodeURIComponent(customerId)}/sites/${encodeURIComponent(siteRef)}`,
  );
}

export async function connectCrawlseoGoogle(
  customerId: string,
  siteRef: string,
  body: { gscProperty?: string; ga4Property?: string },
): Promise<PlatformGoogleResult> {
  return platformRequest<PlatformGoogleResult>(
    "POST",
    `/api/internal/platform/tenants/${encodeURIComponent(customerId)}/sites/${encodeURIComponent(siteRef)}/google`,
    body,
  );
}
