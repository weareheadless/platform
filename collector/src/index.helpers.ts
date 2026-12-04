import type { RunDraft, RunInput } from "@platform/contracts/ingest";

export type Source = {
  name: string;
  collect(since: Date): Promise<RunDraft[]>;
};

export type SourceGroup = { source: string; runs: RunDraft[]; error?: string };

/**
 * Run every source, never letting one failure stop the rest, and report the failure as a run
 * itself so a broken collector is visible in the same interface as everything else.
 */
export async function collectAll(sources: Source[], since: Date): Promise<SourceGroup[]> {
  const groups: SourceGroup[] = [];

  for (const source of sources) {
    try {
      groups.push({ source: source.name, runs: await source.collect(since) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      groups.push({
        source: source.name,
        runs: [
          {
            sourceRef: `collector-failure:${source.name}:${new Date().toISOString()}`,
            lane: laneOf(source.name),
            customerKey: { system: "collector", value: source.name },
            stage: "collector",
            status: "failed",
            trigger: "schedule",
            summary: `collector source ${source.name} failed: ${message.slice(0, 200)}`,
            errorCode: "COLLECTOR_FAILED",
            errorDetail: message.slice(0, 4000),
          },
        ],
        error: message,
      });
    }
  }

  return groups;
}

function laneOf(source: string): RunDraft["lane"] {
  const lane = source.split(":")[0];
  return lane === "social" || lane === "articles" || lane === "newsletter" || lane === "website" ? lane : "website";
}
