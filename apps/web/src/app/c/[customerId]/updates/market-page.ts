import type { D1Database } from "@/lib/d1";
import { listResearchFindings, type ResearchList } from "@/lib/research";
import { marketResearchSiteId } from "@/lib/market-research";

export async function marketPage(database: D1Database, customerId: string, cursor?: string): Promise<ResearchList> {
  const site = await marketResearchSiteId(database, customerId);
  if (!site) return { items: [], total: 0, nextCursor: null, notConfigured: true, failed: false };
  return listResearchFindings(site, { market: true, limit: 60, cursor });
}
