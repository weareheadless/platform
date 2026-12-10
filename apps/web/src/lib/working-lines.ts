/**
 * What the chat says while a turn runs: one vague line, never the machinery.
 *
 * The workspace writes a step for every tool call — the command, the file, the arguments — and those
 * steps used to be copied into the owner's chat as they arrived, so she watched
 * `sed -n '320,350p' src/components/Header.astro` and `npm run build` scroll past under her own
 * question. That is how the assistant works, not what she asked for. The owner's words: "we
 * shouldnt see the scripts she runs in the chat window, instead we should add some random developer
 * humour explaining vaguely what she does".
 *
 * So the line is a mood, not a log: it says someone is at work, in the register a developer uses
 * when they are nearly done and not yet ready to be asked. Nothing here may claim a specific act
 * (no "running the tests" when the turn may be looking at a stylesheet), and none of it names a
 * file, a command or a tool.
 *
 * `step` advances the line, so a turn that keeps working changes what it says without anything
 * being invented: the fallback index is elapsed time, for the case where nothing has written one.
 */
export const WORKING_LINES = [
  "Poking at it…",
  "Consulting the rubber duck…",
  "Reading the fine print in my own code…",
  "Trying the obvious thing first…",
  "Undoing the obvious thing…",
  "Measuring twice…",
  "Convincing the stylesheet…",
  "Squinting at a diff…",
  "Blaming the cache, checking anyway…",
  "Counting pixels one at a time…",
  "Asking the browser politely…",
  "Double-checking something that was fine…",
  "Letting it settle…",
  "Nearly there, probably…",
] as const;

/** A line from the list, advanced by the step that is running (or by the clock, with none). */
export function workingLine(step?: number): string {
  const index = step ?? Math.floor(Date.now() / 20_000);
  return WORKING_LINES[Math.abs(index) % WORKING_LINES.length] ?? WORKING_LINES[0];
}
