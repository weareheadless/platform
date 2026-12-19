import { formatDuration, type DelayPhase, type TurnTiming } from "@/lib/workspace-timings";

/**
 * How long this answer took, and where the time went — measured, not estimated.
 *
 * The owner's question after a slow turn is "why did that take nine minutes?", asked in the chat.
 * So the answer carries its own measurement: the workspace that ran the turn stores when it
 * accepted the request, when the turn started, when the model first answered, when it exited and
 * how much of that was inside tool calls (lib/workspace-timings.ts), and the reply keeps those
 * marks beside it (migrations/0041).
 *
 * Two durations meet here and must not be confused. What the owner felt is the gap between her
 * message and this answer, which the conversation itself records; what the workspace measured is
 * its own span, from accepting the request to the answer existing. A gap between them is time the
 * dashboard spent before the workspace had it, so it is named as its own phase rather than
 * hidden inside the total. A turn that measured nothing shows nothing.
 *
 * The phases are in the owner's words: the workspace's labels name its own machinery (OpenCode,
 * tool calls), and that is not what she is owed in her chat.
 */

const PHASE_WORDS: Record<string, string> = {
  "waiting to start": "queued",
  "preparing the preview": "updating the preview",
  "starting OpenCode": "starting up",
  "the turn's own work": "thinking and changing the site",
  "reading the answer": "reading the answer back",
};

/** A phase worth a line: below a second it is noise next to a turn measured in minutes. */
const SHOWN_MS = 900;

function phases(timing: TurnTiming, waiting: number): DelayPhase[] {
  const shown: DelayPhase[] = waiting > SHOWN_MS
    ? [{ label: "waiting for the assistant to pick it up", ms: waiting }]
    : [];
  for (const phase of timing.phases) {
    if (phase.ms < SHOWN_MS) continue;
    const label = PHASE_WORDS[phase.label] ?? phase.label;
    // "inside tool calls" is a share of "the turn's own work", not another block of time.
    shown.push({ label: phase.label === "inside tool calls" ? `of that, in the steps it ran` : label, ms: phase.ms });
  }
  return shown;
}

export function TurnTimingLine({
  timing,
  askedAt,
  answeredAt,
}: {
  timing?: TurnTiming | null;
  /** Her message that this answers; absent on a message the assistant started itself. */
  askedAt?: string | null;
  answeredAt: string;
}) {
  if (!timing) return null;
  const asked = askedAt ? Date.parse(askedAt) : Number.NaN;
  const answered = Date.parse(answeredAt);
  const wall = Number.isFinite(asked) && Number.isFinite(answered) && answered >= asked ? answered - asked : null;
  /* The workspace's span is the evidence; the wall is what she waited. When they disagree the
     difference is the dashboard's own delay, and it is shown rather than folded in. */
  const total = wall !== null && wall >= timing.ms ? wall : timing.ms;
  const waiting = total - timing.ms;
  const steps = timing.tools && timing.tools > 0 ? ` · ${timing.tools} ${timing.tools === 1 ? "step" : "steps"}` : "";
  const detail = phases(timing, waiting);
  return (
    <details className="chat-timing">
      <summary>
        {formatDuration(total)}
        {steps}
      </summary>
      <ul>
        {detail.map((phase) => (
          <li key={phase.label}>
            <span>{phase.label}</span>
            <span>{formatDuration(phase.ms)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
