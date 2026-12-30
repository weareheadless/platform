import type { Config } from "./config";
import {
  hubspotAuth,
  hubspotRequest,
  isSentEmail,
  type HubspotAuth,
} from "./content/newsletter";

/**
 * The collector's pull side of the owner's newsletter pick.
 *
 * The platform stores one durable command per press and never calls HubSpot. On its five-minute
 * run the collector pulls pending commands from the authenticated ingest lane, applies each with
 * the composer's own HubSpot token (set the subscriber list the previous sends used on the chosen
 * draft, archive the other draft), reads both back, and posts the result. It never publishes or
 * sends an email: "sent" is only HubSpot's PUBLISHED state with a publish date, read by the
 * collector's normal content readback.
 */

export type NewsletterAction = {
  id: string;
  customerId: string;
  siteId: string;
  groupKey: string;
  portal: string;
  chosenItemId: string;
  chosenExternalId: string;
  chosenExpectedUpdatedAt: string;
  otherItemId: string;
  otherExternalId: string;
  otherExpectedUpdatedAt: string;
  status: string;
};

export type NewsletterActionResult = {
  id: string;
  status: "succeeded" | "failed" | "uncertain";
  code: string;
  detail?: string | null;
  state?: string | null;
  resultUpdatedAt?: string | null;
  appliedListId?: string | null;
  otherArchivedAt?: string | null;
};

export type HubspotEmailBody = {
  id?: string | number;
  state?: string;
  isPublished?: boolean;
  publishDate?: string;
  publishedAt?: string;
  updatedAt?: string;
  archived?: boolean;
  contactLists?: { include?: string[]; exclude?: string[] } | string[];
  to?: { contactLists?: { include?: string[]; exclude?: string[] } | string[]; contactIds?: unknown } & Record<string, unknown>;
  [key: string]: unknown;
};

export type HubspotAnswer = { ok: boolean; status: number; body?: unknown };

export interface NewsletterActionClient {
  getEmail(id: string): Promise<HubspotAnswer>;
  updateEmail(id: string, payload: Record<string, unknown>): Promise<HubspotAnswer>;
  deleteEmail(id: string): Promise<HubspotAnswer>;
  listEmails(limit?: number): Promise<HubspotAnswer>;
}

function listInclude(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry)).filter(Boolean);
  if (value && typeof value === "object") {
    const include = (value as { include?: unknown }).include;
    if (Array.isArray(include)) return include.map((entry) => String(entry)).filter(Boolean);
  }
  return [];
}

function contactListsOf(email: HubspotEmailBody): string[] {
  return listInclude(email.to?.contactLists);
}

function emailIdOf(email: HubspotEmailBody, fallback: string): string {
  return email.id != null && String(email.id) ? String(email.id) : fallback;
}

function sameList(left: string[], right: string[]): boolean {
  if (!right.length) return false;
  return right.every((id) => left.includes(id));
}

export function liveNewsletterActionClient(auth: HubspotAuth, fetchImpl: typeof fetch = fetch): NewsletterActionClient {
  return {
    getEmail: (id) => hubspotRequest(auth, "GET", `/${encodeURIComponent(id)}`, undefined, fetchImpl),
    updateEmail: (id, payload) => hubspotRequest(auth, "PATCH", `/${encodeURIComponent(id)}`, payload, fetchImpl),
    deleteEmail: (id) => hubspotRequest(auth, "DELETE", `/${encodeURIComponent(id)}`, undefined, fetchImpl),
    listEmails: (limit = 100) => hubspotRequest(auth, "GET", `?limit=${limit}`, undefined, fetchImpl),
  };
}

function isPublishedEmail(email: HubspotEmailBody): boolean {
  return isSentEmail(email as never) || (email.state === "PUBLISHED" && email.isPublished !== false);
}

function publishedStamp(email: HubspotEmailBody): number {
  const raw = email.publishedAt ?? email.publishDate ?? email.updatedAt ?? "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The subscriber list the previous sends used, read from HubSpot itself. No portal or list id is
 * in code: the latest published email with a non-empty contact list supplies it (skipping the two
 * drafts this pick acts on).
 */
export function subscriberListsFromEmails(emails: HubspotEmailBody[], excludeIds: string[]): string[] {
  const previous = emails
    .filter((email) => !excludeIds.includes(emailIdOf(email, "")))
    .filter((email) => isPublishedEmail(email) && Boolean(email.publishedAt || email.publishDate))
    .filter((email) => contactListsOf(email).length > 0)
    .sort((a, b) => publishedStamp(b) - publishedStamp(a));
  return previous.length ? contactListsOf(previous[0]!) : [];
}

async function safe<T>(call: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await call();
  } catch {
    return fallback;
  }
}

function failureFromStatus(
  answer: HubspotAnswer,
  fallback: "hubspot_unavailable" | "hubspot_refused" | "draft_missing" = "hubspot_unavailable",
): { status: "failed"; code: string; detail: string } {
  if (answer.status === 401 || answer.status === 403) {
    return { status: "failed", code: "hubspot_auth", detail: `HubSpot returned ${answer.status}.` };
  }
  if (answer.status === 404) {
    return { status: "failed", code: "draft_missing", detail: "HubSpot no longer has that draft." };
  }
  return {
    status: "failed",
    code: fallback,
    detail: answer.status ? `HubSpot returned ${answer.status}.` : "HubSpot could not be reached.",
  };
}

function uncertain(detail: string): Omit<NewsletterActionResult, "id"> {
  return { status: "uncertain", code: "uncertain", detail };
}

export async function applyNewsletterAction(
  action: NewsletterAction,
  client: NewsletterActionClient,
  options: { now?: () => Date; subscriberLists?: string[] } = {},
): Promise<NewsletterActionResult> {
  const now = options.now ?? (() => new Date());
  const base = { id: action.id };
  const chosenId = action.chosenExternalId;
  const otherId = action.otherExternalId;

  const chosenAnswer = await safe(
    () => client.getEmail(chosenId),
    { ok: false, status: 0 } as HubspotAnswer,
  );
  if (!chosenAnswer.ok) {
    if (chosenAnswer.status === 404) {
      return { ...base, status: "failed", code: "draft_missing", detail: "The chosen draft is no longer in HubSpot." };
    }
    return { ...base, ...failureFromStatus(chosenAnswer) };
  }
  const chosenBefore = (chosenAnswer.body ?? {}) as HubspotEmailBody;
  if (chosenBefore.archived) {
    return { ...base, status: "failed", code: "draft_missing", detail: "The chosen draft was archived in HubSpot." };
  }
  if (isPublishedEmail(chosenBefore)) {
    return { ...base, status: "failed", code: "already_published", detail: "The chosen draft has already been published." };
  }
  if (emailIdOf(chosenBefore, chosenId) !== chosenId) {
    return { ...base, status: "failed", code: "draft_mismatch", detail: "HubSpot returned a different draft." };
  }

  let targetLists = options.subscriberLists;
  if (!targetLists) {
    const listAnswer = await safe(
      () => client.listEmails(100),
      { ok: false, status: 0 } as HubspotAnswer,
    );
    if (!listAnswer.ok) return { ...base, ...failureFromStatus(listAnswer) };
    const results = ((listAnswer.body as { results?: HubspotEmailBody[] } | null)?.results ?? []) as HubspotEmailBody[];
    targetLists = subscriberListsFromEmails(results, [chosenId, otherId]);
  }
  if (!targetLists.length) {
    return {
      ...base,
      status: "failed",
      code: "no_subscriber_list",
      detail: "No earlier published send named a subscriber list.",
    };
  }

  const otherAnswer = await safe(
    () => client.getEmail(otherId),
    { ok: false, status: 0 } as HubspotAnswer,
  );
  const otherMissing = !otherAnswer.ok && otherAnswer.status === 404;
  if (!otherAnswer.ok && !otherMissing) return { ...base, ...failureFromStatus(otherAnswer) };
  const otherBefore = otherAnswer.ok ? ((otherAnswer.body ?? {}) as HubspotEmailBody) : null;
  const otherArchivedBefore = otherMissing || Boolean(otherBefore?.archived);

  const beforeLists = contactListsOf(chosenBefore);
  const listAlreadyApplied = sameList(beforeLists, targetLists);
  const chosenUpdatedAt = String(chosenBefore.updatedAt ?? "");

  if (chosenUpdatedAt !== action.chosenExpectedUpdatedAt) {
    // The version the owner saw moved. If our own subscriber list is already on it, an earlier
    // attempt reached HubSpot and its answer was lost: finish the other draft's archive below.
    if (!listAlreadyApplied) {
      return {
        ...base,
        status: "failed",
        code: "stale_artifact",
        detail: "The chosen draft changed in HubSpot since the owner looked at it.",
      };
    }
  } else {
    if (otherMissing && !listAlreadyApplied) {
      return { ...base, status: "failed", code: "draft_missing", detail: "The other draft is no longer in HubSpot." };
    }
    if (otherBefore && !otherArchivedBefore) {
      if (emailIdOf(otherBefore, otherId) !== otherId) {
        return { ...base, status: "failed", code: "draft_mismatch", detail: "HubSpot returned a different other draft." };
      }
      if (String(otherBefore.updatedAt ?? "") !== action.otherExpectedUpdatedAt) {
        return {
          ...base,
          status: "failed",
          code: "stale_artifact",
          detail: "The other draft changed in HubSpot since the owner looked at it.",
        };
      }
    }
  }

  if (!listAlreadyApplied) {
    const to = (chosenBefore.to ?? {}) as Record<string, unknown>;
    const existing = (to.contactLists ?? {}) as { exclude?: string[] };
    const payload = {
      to: {
        ...to,
        contactLists: { include: targetLists, exclude: Array.isArray(existing.exclude) ? existing.exclude : [] },
      },
    };
    const patchAnswer = await safe(
      () => client.updateEmail(chosenId, payload),
      { ok: false, status: 0 } as HubspotAnswer,
    );
    if (!patchAnswer.ok) {
      if (patchAnswer.status === 401 || patchAnswer.status === 403) {
        return { ...base, ...failureFromStatus(patchAnswer, "hubspot_refused") };
      }
      if (patchAnswer.status >= 500 || patchAnswer.status === 0) {
        return { ...base, ...uncertain("HubSpot did not answer the update; the next pull reads it back.") };
      }
      return { ...base, ...failureFromStatus(patchAnswer, "hubspot_refused") };
    }
    const readAnswer = await safe(
      () => client.getEmail(chosenId),
      { ok: false, status: 0 } as HubspotAnswer,
    );
    if (!readAnswer.ok) {
      return { ...base, ...uncertain("HubSpot's readback of the chosen draft failed; the next pull reads it back.") };
    }
    const readEmail = (readAnswer.body ?? {}) as HubspotEmailBody;
    if (!sameList(contactListsOf(readEmail), targetLists)) {
      return {
        ...base,
        status: "failed",
        code: "hubspot_refused",
        detail: "HubSpot did not read back the subscriber list on the chosen draft.",
      };
    }
  }

  if (!otherArchivedBefore) {
    const deleteAnswer = await safe(
      () => client.deleteEmail(otherId),
      { ok: false, status: 0 } as HubspotAnswer,
    );
    if (!deleteAnswer.ok && deleteAnswer.status !== 404) {
      if (deleteAnswer.status === 401 || deleteAnswer.status === 403) {
        return { ...base, ...failureFromStatus(deleteAnswer, "hubspot_refused") };
      }
      return {
        ...base,
        status: "failed",
        code: "other_archive_failed",
        detail: deleteAnswer.status
          ? `HubSpot returned ${deleteAnswer.status} archiving the other draft.`
          : "HubSpot could not be reached to archive the other draft.",
      };
    }
    const archiveCheck = await safe(
      () => client.getEmail(otherId),
      { ok: false, status: 0 } as HubspotAnswer,
    );
    const archived =
      (!archiveCheck.ok && archiveCheck.status === 404) ||
      (archiveCheck.ok && Boolean(((archiveCheck.body ?? {}) as HubspotEmailBody).archived));
    if (!archived) {
      return {
        ...base,
        status: "failed",
        code: "other_archive_failed",
        detail: "HubSpot did not read back the other draft as archived.",
      };
    }
  }

  const finalAnswer = await safe(
    () => client.getEmail(chosenId),
    { ok: false, status: 0 } as HubspotAnswer,
  );
  if (!finalAnswer.ok) {
    return { ...base, ...uncertain("HubSpot's final readback of the chosen draft failed; the next pull reads it back.") };
  }
  const finalEmail = (finalAnswer.body ?? {}) as HubspotEmailBody;
  if (!sameList(contactListsOf(finalEmail), targetLists)) {
    return {
      ...base,
      status: "failed",
      code: "hubspot_refused",
      detail: "HubSpot's final readback did not include the subscriber list.",
    };
  }
  const state = typeof finalEmail.state === "string" ? finalEmail.state : null;
  return {
    ...base,
    status: "succeeded",
    code: listAlreadyApplied ? "already_picked" : "picked_ready",
    detail: null,
    state,
    resultUpdatedAt: typeof finalEmail.updatedAt === "string" ? finalEmail.updatedAt : null,
    appliedListId: targetLists.join(","),
    otherArchivedAt: now().toISOString(),
  };
}

/** Pull pending picks from the platform's authenticated ingest lane and post each readback. */
export async function pullNewsletterActions(
  config: Config,
  options: {
    fetch?: typeof fetch;
    now?: () => Date;
    auth?: HubspotAuth | null;
    client?: NewsletterActionClient;
    log?: (line: string) => void;
  } = {},
): Promise<number> {
  const fetchImpl = options.fetch ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const portal = config.newsletterHubspotPortal.trim();
  if (!portal) return 0;
  const auth = options.auth === undefined ? hubspotAuth(config.newsletterHubspotEnv) : options.auth;
  if (!auth && !options.client) return 0;
  const baseUrl = config.ingestUrl.replace(/\/runs$/, "/newsletter-actions");
  const headers = { authorization: `Bearer ${config.ingestToken}`, "content-type": "application/json" };

  let claimed: NewsletterAction[] = [];
  try {
    const response = await fetchImpl(`${baseUrl}?portal=${encodeURIComponent(portal)}`, {
      headers: { authorization: `Bearer ${config.ingestToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      log(`  newsletter actions: pull returned ${response.status}`);
      return 0;
    }
    const body = (await response.json()) as { actions?: NewsletterAction[] };
    claimed = Array.isArray(body.actions) ? body.actions : [];
  } catch (error) {
    log(`  newsletter actions: pull failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }

  const client = options.client ?? liveNewsletterActionClient(auth!, fetchImpl);
  let applied = 0;
  for (const action of claimed) {
    if (action.portal !== portal) continue;
    const result = await applyNewsletterAction(action, client, { now: options.now });
    try {
      const post = await fetchImpl(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(result),
        signal: AbortSignal.timeout(30_000),
      });
      if (!post.ok) log(`  newsletter action ${action.id}: result POST returned ${post.status}`);
      else applied += 1;
    } catch (error) {
      log(`  newsletter action ${action.id}: result POST failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    log(`  newsletter action ${action.id}: ${result.status} ${result.code}`);
  }
  return applied;
}
