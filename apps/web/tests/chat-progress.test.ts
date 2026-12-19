import { describe, expect, it } from "vitest";

import { saveOwnerMessage, setProgress } from "@/lib/webmaster";
import { WORKING_LINES, workingLine } from "@/lib/working-lines";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * What the chat says while a turn runs.
 *
 * The owner watched her own request sit on a still line and asked why it was slow, so the turn
 * started naming its work from the tool it was calling. On the workspace lane that name is the
 * command itself, and her chat filled with the scripts — `sed -n '320,350p' src/components/Header.astro`.
 * She asked for the opposite: a vague line of developer humour that says someone is at work. The
 * rule that has to hold is that the line never carries a file, a command or a tool name, and that
 * it moves on as the work does, so the wait never reads as a hang.
 */

describe("what a running turn says it is doing", () => {
  it("never carries a script, a path or a tool name", () => {
    for (const line of WORKING_LINES) {
      expect(line).not.toMatch(/[\\/]/);
      expect(line).not.toMatch(/\.(ts|tsx|astro|css|json|md|js|webp|woff2)\b/);
      expect(line).not.toMatch(/\b(sed|bash|npm|npx|git|curl|grep|opencode|tool|src)\b/i);
    }
  });

  it("moves on with the work instead of repeating one line", () => {
    expect(workingLine(0)).toBe(WORKING_LINES[0]);
    expect(workingLine(1)).toBe(WORKING_LINES[1]);
    // A long turn wraps rather than running out of things to say.
    expect(workingLine(WORKING_LINES.length)).toBe(WORKING_LINES[0]);
    // A counter that starts below zero still lands on a line.
    expect(WORKING_LINES).toContain(workingLine(-3));
  });

  it("writes the line on the owner's own message, shortened to fit", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
      .run();
    const id = await saveOwnerMessage(database, "site-a", "space the letters out", "owner");

    await setProgress(database, id, workingLine(1));

    const row = sqlite.prepare("SELECT progress FROM chat_messages WHERE id = ?").get(id) as { progress: string | null };
    expect(row.progress).toBe(workingLine(1));

    await setProgress(database, id, "x".repeat(400));
    const long = sqlite.prepare("SELECT progress FROM chat_messages WHERE id = ?").get(id) as { progress: string | null };
    expect(long.progress).toHaveLength(120);
  });

  it("says nothing at all when there is no message to write it on", async () => {
    const { database } = testDatabase();
    await expect(setProgress(database, "", "Working on it")).resolves.toBeUndefined();
  });
});
