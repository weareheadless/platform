/**
 * The workspace's timing marks, read as the delay phases the owner can be told about.
 *
 * The workspace API stores a job's marks as it runs — when the request arrived, when the turn
 * started, when OpenCode answered first, when each tool ran, when the answer existed, and when a
 * preview was prepared and ready. This file is the client half of that contract: it turns those
 * stamps into phases with measured durations, and it never invents a phase for a mark that was
 * not recorded. A gap between two marks stays named as a gap.
 *
 * Payload: `GET {prefix}/chat/conversations/{id}` → `jobs[0].timings`, and
 * `GET {prefix}/chat/status` → `active_job.timings` while a turn runs.
 */

/** One tool call the turn made, as the workspace recorded it (milliseconds after the turn started). */
export type ToolSpan = { tool: string; start: number; end: number };

/** Every mark the workspace can store on a job. All optional: an older job has none. */
export type JobTimings = {
  /** Epoch ms: the request reached the workspace. */
  accepted_at?: number;
  /** Epoch ms: the turn left the queue and started (turns are serialised per tenant). */
  queue_start_at?: number;
  /** Epoch ms: the working-copy preview began being prepared, and was ready. */
  preview_prepare_at?: number;
  preview_ready_at?: number;
  /** Milliseconds after the turn started. */
  "turn.opencode_start"?: number;
  "turn.first_event"?: number;
  "turn.opencode_exit"?: number;
  "turn.final_answer"?: number;
  "turn.tool_count"?: number;
  "turn.tool_ms"?: number;
  /** Which OpenCode session this turn ran in, and whether it was continued. */
  "turn.session"?: string;
  "turn.resumed"?: boolean;
  "turn.tools"?: ToolSpan[];
  [stage: string]: unknown;
};

export type DelayPhase = { label: string; ms: number };

const mark = (timings: JobTimings, stage: string): number | null => {
  const value = timings[stage];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

/** The epoch-relative spans the workspace measures before the turn (queue) and after it (preview). */
function wallPhases(timings: JobTimings): DelayPhase[] {
  const phases: DelayPhase[] = [];
  const accepted = mark(timings, "accepted_at");
  const queued = mark(timings, "queue_start_at");
  if (accepted !== null && queued !== null && queued >= accepted) phases.push({ label: "waiting to start", ms: queued - accepted });
  const prepared = mark(timings, "preview_prepare_at");
  const ready = mark(timings, "preview_ready_at");
  if (prepared !== null && ready !== null && ready >= prepared) phases.push({ label: "preparing the preview", ms: ready - prepared });
  return phases;
}

/** The stages inside the turn, all relative to the turn's own start, so they need no wall clock. */
function turnPhases(timings: JobTimings): DelayPhase[] {
  const phases: DelayPhase[] = [];
  const started = mark(timings, "turn.opencode_start");
  const first = mark(timings, "turn.first_event");
  const exited = mark(timings, "turn.opencode_exit");
  const answered = mark(timings, "turn.final_answer");
  if (started !== null && first !== null && first >= started) phases.push({ label: "starting OpenCode", ms: first - started });
  if (first !== null && exited !== null && exited >= first) phases.push({ label: "the turn's own work", ms: exited - first });
  if (exited !== null && answered !== null && answered >= exited) phases.push({ label: "reading the answer", ms: answered - exited });
  const tools = mark(timings, "turn.tool_ms");
  if (tools !== null && tools > 0) phases.push({ label: "inside tool calls", ms: tools });
  return phases;
}

/**
 * Where this job's time went, in the order it happened, from recorded marks only.
 *
 * A duration that was not recorded is absent, not zero and not guessed: a caller that shows the
 * list says nothing rather than naming a delay it cannot evidence.
 */
export function jobPhases(timings: JobTimings | null | undefined): DelayPhase[] {
  if (!timings || typeof timings !== "object") return [];
  return [...wallPhases(timings), ...turnPhases(timings)];
}

/** The job's whole measured span: request accepted to the last mark it has, or null if untimed. */
export function jobElapsedMs(timings: JobTimings | null | undefined): number | null {
  if (!timings || typeof timings !== "object") return null;
  const accepted = mark(timings, "accepted_at");
  if (accepted === null) return null;
  const candidates = [
    mark(timings, "preview_ready_at"),
    mark(timings, "queue_start_at"),
  ].filter((value): value is number => value !== null);
  const turn = mark(timings, "turn.final_answer") ?? mark(timings, "turn.opencode_exit");
  if (turn !== null) candidates.push((mark(timings, "queue_start_at") ?? accepted) + turn);
  if (!candidates.length) return null;
  return Math.max(...candidates) - accepted;
}

/** How many tool calls the turn made, from the recorded spans (never from the prose). */
export function jobToolCount(timings: JobTimings | null | undefined): number | null {
  if (!timings || typeof timings !== "object") return null;
  const count = mark(timings, "turn.tool_count");
  if (count !== null) return count;
  const spans = timings["turn.tools"];
  return Array.isArray(spans) ? spans.length : null;
}

/**
 * The turn as its answer carries it: the measured span, how many tool calls, and the phases.
 *
 * This is what is stored beside the reply (migrations/0041) rather than the raw marks — the chat
 * asks three questions of it ("how long", "how much work", "where did it go"), and the spans and
 * epoch stamps behind those answers are the workspace's, not the page's.
 */
export type TurnTiming = { ms: number; tools: number | null; phases: DelayPhase[] };

/**
 * The workspace's own span for the answer: from accepting the request to the turn's answer
 * existing. The preview's preparation is deliberately outside it — that keeps going after the
 * reply is written, and a duration that grows while the owner reads would not be the turn's.
 */
export function answerSpanMs(timings: JobTimings | null | undefined): number | null {
  if (!timings || typeof timings !== "object") return null;
  const accepted = mark(timings, "accepted_at");
  const exit = mark(timings, "turn.final_answer") ?? mark(timings, "turn.opencode_exit");
  if (accepted === null || exit === null) return null;
  return (mark(timings, "queue_start_at") ?? accepted) + exit - accepted;
}

/**
 * A turn's timing ready to be shown, or null when the workspace recorded nothing to show.
 *
 * Null matters: an older job, or a turn that ran somewhere that does not measure (a connector
 * lane), must produce no line at all rather than "0 s" — a duration nobody measured is a lie.
 */
export function turnTiming(timings: JobTimings | null | undefined): TurnTiming | null {
  const phases = jobPhases(timings);
  const ms = answerSpanMs(timings) ?? jobElapsedMs(timings);
  const tools = jobToolCount(timings);
  if (ms === null && !phases.length && tools === null) return null;
  return { ms: ms ?? phases.reduce((sum, phase) => sum + phase.ms, 0), tools, phases };
}

/** A duration in the owner's words: whole seconds below a minute, minutes and seconds above it. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 s";
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}
