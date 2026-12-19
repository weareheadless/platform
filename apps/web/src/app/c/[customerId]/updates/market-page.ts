import type { D1Database } from "@/lib/d1";
import { listResearchFindings, type ResearchList } from "@/lib/research";
import { readBindings } from "@/lib/views";

export async function marketPage(database: D1Database, customerId: string, cursor?: string): Promise<ResearchList> {
  const bindings = await readBindings(database, customerId);
  const site = bindings.find(binding => binding.system === "crawlseo_site")?.value;
  if (!site) return { items: [], total: 0, nextCursor: null, notConfigured: true, failed: false };
  return listResearchFindings(site, { market: true, limit: 60, cursor });
}
