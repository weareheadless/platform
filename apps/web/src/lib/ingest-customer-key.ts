/**
 * Which customer an ingested run or item belongs to.
 *
 * Sources name the customer the way their app knows it. The platform's own id is the answer
 * wherever a source can give it: `{ system: "customer", value: <customerId> }`, a CrawlSEO
 * `platform:<customerId>[:<siteId>]` ref, or a Cicero brand that is already named by its
 * customer id. Only an id an outside service issued is looked up in `bindings`.
 */
import { parseCrawlseoRef } from "./crawlseo-refs";
import type { D1Database } from "./d1";

export type CustomerKey = { system: string; value: string };

export async function customerKeyResolver(database: D1Database): Promise<(key: CustomerKey) => string | null> {
  const [bindings, customers] = await Promise.all([
    database.prepare("SELECT system, value, customer_id FROM bindings").all<{ system: string; value: string; customer_id: string }>(),
    database.prepare("SELECT id FROM customers").all<{ id: string }>(),
  ]);
  const known = new Set((customers.results ?? []).map((row) => row.id));
  const mapped = new Map((bindings.results ?? []).map((row) => [`${row.system}:${row.value}`, row.customer_id]));
  return (key) => {
    const value = key.value.trim();
    if (key.system === "customer") return known.has(value) ? value : null;
    const ref = parseCrawlseoRef(value);
    if (ref) return known.has(ref.customerId) ? ref.customerId : null;
    const bound = mapped.get(`${key.system}:${value}`);
    if (bound) return bound;
    if (key.system === "cicero_brand" && known.has(value)) return value;
    return null;
  };
}
