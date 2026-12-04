import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { RunDraft, RunInput } from "@platform/contracts/ingest";

import type { Source } from "../index.helpers";
import { iso } from "../time";

type Publication = {
  idempotency_key?: string;
  render_id?: string;
  status?: string;
  provider_post_id?: string;
  published_at?: string;
  caption?: string;
};

/** Cicero writes one JSON per published or scheduled post, under the brand folder. */
export function publicationRun(brand: string, fileName: string, publication: Publication): RunDraft {
  const status =
    publication.status === "published" ? "succeeded" : publication.status === "scheduled" ? "running" : "unknown";

  const artifacts: RunDraft["artifacts"] = [];
  if (publication.provider_post_id) {
    artifacts.push({ kind: "post", externalId: publication.provider_post_id, label: brand });
  }
  if (publication.render_id) {
    artifacts.push({ kind: "render", externalId: publication.render_id, label: brand });
  }

  return {
    sourceRef: `${brand}/${fileName}`,
    lane: "social",
    customerKey: { system: "cicero_brand", value: brand },
    stage: "publish",
    status,
    startedAt: iso(publication.published_at),
    finishedAt: iso(publication.published_at),
    trigger: "schedule",
    summary: publication.caption ? publication.caption.slice(0, 140) : null,
    ...(status === "unknown" ? { raw: JSON.stringify(publication).slice(0, 20000) } : {}),
    artifacts,
  };
}

export function ciceroPublicationsSource(brandsDir: string): Source {
  return {
    name: "cicero:publication",
    async collect(since: Date): Promise<RunDraft[]> {
      const runs: RunDraft[] = [];
      let brands;
      try {
        brands = await readdir(brandsDir, { withFileTypes: true });
      } catch {
        return runs; // No Cicero on this host is not a failure to report.
      }

      for (const brand of brands) {
        if (!brand.isDirectory()) continue;
        const directory = join(brandsDir, brand.name, "social", "publications");
        let files;
        try {
          files = await readdir(directory);
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.endsWith(".json")) continue;
          try {
            const publication = JSON.parse(await readFile(join(directory, file), "utf8")) as Publication;
            const at = publication.published_at ? Date.parse(publication.published_at) : NaN;
            if (Number.isFinite(at) && at < since.getTime()) continue;
            runs.push(publicationRun(brand.name, file, publication));
          } catch (error) {
            runs.push({
              sourceRef: `${brand.name}/${file}`,
              lane: "social",
              customerKey: { system: "cicero_brand", value: brand.name },
              stage: "publish",
              status: "unknown",
              trigger: "schedule",
              summary: "a publication file could not be read",
              raw: error instanceof Error ? error.message.slice(0, 20000) : String(error).slice(0, 20000),
            });
          }
        }
      }
      return runs;
    },
  };
}
