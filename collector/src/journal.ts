import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type JournalEntry = { MESSAGE?: string; __REALTIME_TIMESTAMP?: string; _SYSTEMD_INVOCATION_ID?: string };

/** journalctl has its own timestamp syntax; it does not accept ISO-8601 with milliseconds. */
export function journalSince(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(
    date.getUTCMinutes(),
  )}:${pad(date.getUTCSeconds())}`;
}

/** Read the social unit's journal as JSON. Read-only; the unit is not touched. */
export async function readJournal(unit: string, since: Date): Promise<JournalEntry[]> {
  const { stdout } = await exec("journalctl", ["-u", unit, "-o", "json", "--no-pager", "--since", journalSince(since)], {
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries: JournalEntry[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as JournalEntry);
    } catch {
      // A line the journal itself could not give as JSON is not a tenant result.
    }
  }
  return entries;
}
