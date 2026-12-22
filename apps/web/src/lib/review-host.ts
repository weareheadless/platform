/**
 * A held review's own origin: `<label>.weareheadless.site`.
 *
 * The label is one random capability (an `r` and 80 bits in lowercase base32) pointing at the
 * review's staged commit. The dispatch Worker reads the label from its HOSTS map before anything
 * else and forwards the request to the tenant's sandbox, where the workspace serves the staged
 * commit's production build natively. Nothing in the URL is a token: a root-relative reference
 * (`/_next/...`, `/_astro/...`) keeps working because the document is served from the host that
 * wrote it.
 *
 * A site's working copy has the same kind of host (`w` plus 80 bits), mapped to
 * `working:<tenant>:<site>` and forwarded natively to the container's `/live` dev server.
 *
 * Entries live for 30 minutes and are refreshed by each frame load. They are deleted when the
 * review is superseded, published, failed or closed, and they lapse on their own otherwise. The
 * map is one key per label plus a reverse key per review/site so cleanup can find the label later.
 */
import { cloudflare, deleteHostKey, readHostKey, writeHostKeyTtl, type Cloudflare } from "@platform/sites";

import { setting } from "./env";

export const REVIEW_HOST_DOMAIN = "weareheadless.site";
export const REVIEW_HOST_TTL_SECONDS = 1800;
export const REVIEW_HOST_LABEL = /^r[a-z2-7]{16}$/;
export const REVIEW_HOST_PREFIX = "review-host:";
export const WORKING_HOST_LABEL = /^w[a-z2-7]{16}$/;
export const WORKING_HOST_PREFIX = "working-host:";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const IDENTITY = /^rev-(?:[0-9a-f]{12}|[0-9a-f]{16})$/;
const TENANT = /^[A-Za-z0-9_-]{1,64}$/;
const SITE = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;

/** One random label: the kind's letter followed by 80 random bits as 16 lowercase base32 characters. */
function mintLabel(letter: "r" | "w"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let label = letter;
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      label += BASE32[(buffer >>> bits) & 31]!;
    }
  }
  return label;
}

/** One random review label: `r` followed by 80 random bits as 16 lowercase base32 characters. */
export function mintReviewLabel(): string {
  return mintLabel("r");
}

/** One random working-copy label: `w` followed by 80 random bits as 16 lowercase base32 characters. */
export function mintWorkingLabel(): string {
  return mintLabel("w");
}

export const reviewHostKey = (label: string): string => `${label}.${REVIEW_HOST_DOMAIN}`;
export const reviewHostReverseKey = (reviewId: string): string => `${REVIEW_HOST_PREFIX}${reviewId}`;
export const reviewHostValue = (tenantId: string, identity: string): string => `review:${tenantId}:${identity}`;
export const workingHostReverseKey = (siteId: string): string => `${WORKING_HOST_PREFIX}${siteId}`;
export const workingHostValue = (tenantId: string, siteId: string): string => `working:${tenantId}:${siteId}`;

async function hostsCloudflare(): Promise<Cloudflare | null> {
  const [accountId, apiToken] = await Promise.all([
    setting("CLOUDFLARE_ACCOUNT_ID"),
    setting("CLOUDFLARE_SITES_TOKEN"),
  ]);
  if (!accountId || !apiToken) return null;
  return cloudflare({ accountId, apiToken });
}

/**
 * Give this review a host whose KV entry points at its tenant and staged revision, refreshing its
 * 30-minute expiry. The label already minted for this exact review is reused while it still points
 * at this review; a missing or colliding label is replaced with a fresh random one.
 */
export async function prepareReviewHost(reviewId: string, tenantId: string, identity: string): Promise<string> {
  if (!reviewId || !reviewId.trim()) throw new Error("a review id is required for a review host");
  if (!TENANT.test(tenantId)) throw new Error(`invalid tenant id for a review host: ${tenantId}`);
  if (!IDENTITY.test(identity)) throw new Error(`invalid revision identity for a review host: ${identity}`);
  const cf = await hostsCloudflare();
  if (!cf) throw new Error("the host map is not configured, so this review cannot be given a host");
  const value = reviewHostValue(tenantId, identity);
  const reverseKey = reviewHostReverseKey(reviewId);
  const stored = (await readHostKey(cf, reverseKey))?.trim() ?? "";
  let label = REVIEW_HOST_LABEL.test(stored) ? stored : "";
  if (label) {
    const current = await readHostKey(cf, reviewHostKey(label));
    if (current !== null && current.trim() !== value) label = "";
  }
  if (!label) label = mintReviewLabel();
  const host = reviewHostKey(label);
  await writeHostKeyTtl(cf, host, value, REVIEW_HOST_TTL_SECONDS);
  await writeHostKeyTtl(cf, reverseKey, label, REVIEW_HOST_TTL_SECONDS);
  return host;
}

/** Delete this review's label and reverse entry, if it has them. Never throws. */
export async function forgetReviewHost(reviewId: string): Promise<void> {
  if (!reviewId || !reviewId.trim()) return;
  try {
    const cf = await hostsCloudflare();
    if (!cf) return;
    const reverseKey = reviewHostReverseKey(reviewId);
    const label = (await readHostKey(cf, reverseKey))?.trim() ?? "";
    if (REVIEW_HOST_LABEL.test(label)) await deleteHostKey(cf, reviewHostKey(label));
    await deleteHostKey(cf, reverseKey);
  } catch (error) {
    console.warn(`[review-host] could not delete the host for review ${reviewId}`, error);
  }
}

/** Delete the hosts of every review in `reviewIds`; each failure is logged, never thrown. */
export async function forgetReviewHosts(reviewIds: string[]): Promise<void> {
  const unique = [...new Set(reviewIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))];
  await Promise.all(unique.map((reviewId) => forgetReviewHost(reviewId)));
}

/**
 * Give this site a working-copy host whose KV entry points at its tenant's `/live` server,
 * refreshing its 30-minute expiry. Reuses the label already minted for this site while it still
 * points at the same tenant and site.
 */
export async function prepareWorkingHost(siteId: string, tenantId: string): Promise<string> {
  if (!SITE.test(siteId)) throw new Error(`invalid site id for a working host: ${siteId}`);
  if (!TENANT.test(tenantId)) throw new Error(`invalid tenant id for a working host: ${tenantId}`);
  const cf = await hostsCloudflare();
  if (!cf) throw new Error("the host map is not configured, so this site cannot be given a working host");
  const value = workingHostValue(tenantId, siteId);
  const reverseKey = workingHostReverseKey(siteId);
  const stored = (await readHostKey(cf, reverseKey))?.trim() ?? "";
  let label = WORKING_HOST_LABEL.test(stored) ? stored : "";
  if (label) {
    const current = await readHostKey(cf, reviewHostKey(label));
    if (current !== null && current.trim() !== value) label = "";
  }
  if (!label) label = mintWorkingLabel();
  const host = reviewHostKey(label);
  await writeHostKeyTtl(cf, host, value, REVIEW_HOST_TTL_SECONDS);
  await writeHostKeyTtl(cf, reverseKey, label, REVIEW_HOST_TTL_SECONDS);
  return host;
}

/** Delete this site's working-copy host and reverse entry, if it has them. Never throws. */
export async function forgetWorkingHost(siteId: string): Promise<void> {
  if (!siteId || !siteId.trim()) return;
  try {
    const cf = await hostsCloudflare();
    if (!cf) return;
    const reverseKey = workingHostReverseKey(siteId);
    const label = (await readHostKey(cf, reverseKey))?.trim() ?? "";
    if (WORKING_HOST_LABEL.test(label)) await deleteHostKey(cf, reviewHostKey(label));
    await deleteHostKey(cf, reverseKey);
  } catch (error) {
    console.warn(`[review-host] could not delete the working host for site ${siteId}`, error);
  }
}
