import { cleanBrandscript } from "./profile";

export function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export function canonicalStory(raw: string) {
  // Exact Settings canonical output, not a cleaned copy of a damaged record.
  const canonical = cleanBrandscript(parseJson(raw));
  return canonical !== null && JSON.stringify(canonical) === raw &&
    new Set(canonical.segments.map(segment => segment.key)).size === canonical.segments.length ? canonical : null;
}

export const eligibleProfile = (customer: string, site: string) =>
  `p.customer_id = ${customer} AND p.status = 'ready' AND (p.site_id IS NULL OR p.site_id = ${site})`;
export const eligibleProfileCount = (customer: string, site: string) =>
  `(SELECT COUNT(*) FROM business_profiles p WHERE ${eligibleProfile(customer, site)})`;
export function currentProfile(customer: string, site: string, profile: string, scope: string, revision: string, story: string) {
  return `${eligibleProfileCount(customer, site)} = 1
    AND EXISTS (SELECT 1 FROM business_profiles p WHERE ${eligibleProfile(customer, site)}
      AND p.id = ${profile} AND p.site_id IS ${scope} AND p.revision = ${revision} AND p.brandscript_json = ${story})`;
}
