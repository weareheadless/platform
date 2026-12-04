import { z } from "zod";

/** The lanes are shell configuration and do not grow per tenant. */
export const LaneId = z.enum(["website", "social", "articles", "newsletter"]);
export type LaneId = z.infer<typeof LaneId>;

/**
 * A run status is what the lane actually did, not what the process exit code said.
 *
 * - running:      started, no end recorded yet
 * - succeeded:    finished, the artifact exists
 * - failed:       finished, the artifact does not exist and the lane said why
 * - skipped:      the lane decided not to run (not due, nothing to do)
 * - waiting_human: a person must act (an issue awaiting a send, an article awaiting approval)
 * - stalled:      started but no update for longer than the lane allows
 * - unknown:      the source emitted something this reader could not parse
 */
export const RunStatus = z.enum([
  "running",
  "succeeded",
  "failed",
  "skipped",
  "waiting_human",
  "stalled",
  "unknown",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunTrigger = z.enum(["schedule", "manual", "unknown"]);
export type RunTrigger = z.infer<typeof RunTrigger>;

export const CustomerKey = z.object({
  /** The binding system, e.g. "crawlseo_project" or "cicero_brand". */
  system: z.string().min(1).max(40),
  /** The value as the source named it, never a display name. */
  value: z.string().min(1).max(300),
});
export type CustomerKey = z.infer<typeof CustomerKey>;

export const Artifact = z.object({
  kind: z.enum(["url", "post", "draft", "render", "report"]),
  label: z.string().max(200).nullish(),
  url: z.string().url().max(2000).nullish(),
  externalId: z.string().max(200).nullish(),
  /** HTTP status of a HEAD without redirects; a fact about the URL, not a verdict on the run. */
  liveStatus: z.number().int().min(100).max(599).nullish(),
  liveLocation: z.string().max(2000).nullish(),
  checkedAt: z.string().datetime().nullish(),
});
export type Artifact = z.infer<typeof Artifact>;

export const RunInput = z.object({
  sourceRef: z.string().min(1).max(500),
  lane: LaneId,
  customerKey: CustomerKey,
  stage: z.string().min(1).max(60),
  status: RunStatus,
  startedAt: z.string().datetime().nullish(),
  finishedAt: z.string().datetime().nullish(),
  trigger: RunTrigger.default("unknown"),
  summary: z.string().max(500).nullish(),
  errorCode: z.string().max(100).nullish(),
  errorDetail: z.string().max(4000).nullish(),
  costMicros: z.number().int().min(0).nullish(),
  /** Only for status "unknown": the text the collector could not parse. */
  raw: z.string().max(20000).nullish(),
  artifacts: z.array(Artifact).max(50).default([]),
});
export type RunInput = z.infer<typeof RunInput>;
/** What a collector builds: the same run before defaults are applied. */
export type RunDraft = z.input<typeof RunInput>;

export const INGEST_BATCH = 500;

export const IngestBody = z.object({
  source: z.string().min(1).max(100),
  runs: z.array(RunInput).max(INGEST_BATCH),
});
export type IngestBody = z.infer<typeof IngestBody>;

export const IngestResponse = z.object({ upserted: z.number(), unmapped: z.number() });
export type IngestResponse = z.infer<typeof IngestResponse>;
