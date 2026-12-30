import type { Item } from "./content";

/**
 * The owner's one pick between a week's newsletter options.
 *
 * This module is pure: it groups a week's HubSpot drafts into one card, gives each option a
 * stable command id for the exact drafts the owner saw (draft id and updated-at), and turns every
 * result code into plain words. The platform never sends a marketing email: after a pick is
 * applied the owner's next press is Send in HubSpot. Published is only ever HubSpot's own state,
 * read back by the collector.
 */

export type NewsletterPickStatus = "pending" | "sending" | "succeeded" | "failed" | "uncertain";

export type NewsletterPickRow = {
  id: string;
  customerId: string;
  siteId: string;
  itemId: string;
  groupKey: string;
  action: "pick";
  portal: string;
  chosenExternalId: string;
  chosenExpectedUpdatedAt: string;
  otherItemId: string;
  otherExternalId: string;
  otherExpectedUpdatedAt: string;
  actor: string;
  status: NewsletterPickStatus;
  resultCode: string | null;
  resultDetail: string | null;
  resultState: string | null;
  resultUpdatedAt: string | null;
  appliedListId: string | null;
  otherArchivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type NewsletterOption = {
  itemId: string;
  label: string;
  subject: string;
  previewText: string | null;
  actionUrl: string | null;
  externalId: string | null;
  externalUpdatedAt: string | null;
  state: string;
  publishedAt: string | null;
  commandId: string | null;
  isChosen: boolean;
  isSent: boolean;
};

export type NewsletterPick = {
  id: string;
  status: NewsletterPickStatus;
  code: string;
  state: string | null;
  chosenItemId: string;
  chosenExternalId: string;
  otherItemId: string;
  otherExternalId: string;
  appliedListId: string | null;
  otherArchivedAt: string | null;
  updatedAt: string;
};

export type NewsletterCard = {
  groupKey: string;
  title: string;
  options: NewsletterOption[];
  pick: NewsletterPick | null;
  /** A pick can still be made from the drafts currently shown. */
  canPick: boolean;
  /** The chosen option has its subscriber list and the other is archived: press Send in HubSpot. */
  ready: boolean;
  /** HubSpot's readback says the chosen email is published, with its publish time. */
  sent: boolean;
  sentAt: string | null;
  sentOption: NewsletterOption | null;
};

export type NewsletterNotice = { line: string; tone: "good" | "bad" | "calm" };

/** Stable id for one pick of one exact pair of drafts: a double press is one command. */
export function newsletterPickCommandId(input: {
  customerId: string;
  siteId: string;
  groupKey: string;
  chosenItemId: string;
  chosenExternalId: string;
  chosenUpdatedAt: string;
  otherItemId: string;
  otherExternalId: string;
  otherUpdatedAt: string;
}): string {
  const key = [
    input.customerId,
    input.siteId,
    input.groupKey,
    "pick",
    input.chosenItemId,
    input.chosenExternalId,
    input.chosenUpdatedAt,
    input.otherItemId,
    input.otherExternalId,
    input.otherUpdatedAt,
  ].join("|");
  return `na_${stableHash(key)}`;
}

function stableHash(input: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
    second = (second << 13) | (second >>> 19);
  }
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

/** The week a newsletter item belongs to. The collector names it; old rows fall back to sourceRef. */
export function newsletterGroupKey(item: Pick<Item, "groupKey" | "sourceRef" | "id">): string {
  const group = item.groupKey?.trim();
  if (group) return group;
  const ref = item.sourceRef?.trim() ?? "";
  return ref.replace(/-[a-z]$/i, "") || ref || item.id;
}

function optionLabel(item: Pick<Item, "sourceRef" | "body" | "id">): string {
  const letter = /-([a-z])$/i.exec(item.sourceRef?.trim() ?? "")?.[1];
  if (letter) return `Option ${letter.toUpperCase()}`;
  const named = /\bOption\s+([A-Z])\b/i.exec(item.body ?? "")?.[1];
  return named ? `Option ${named.toUpperCase()}` : "";
}

function groupTitle(items: Pick<Item, "body" | "title">[]): string {
  const first = items.find((item) => item.body?.trim())?.body?.trim() ?? items.find((item) => item.title?.trim())?.title?.trim() ?? "";
  const stripped = first.replace(/\s*[·\-—|]\s*Option\s+[A-Z]\s*$/i, "").trim();
  return stripped || "Newsletter";
}

function sortOptions(items: Item[]): Item[] {
  return [...items].sort((a, b) => {
    const left = a.sourceRef ?? a.id;
    const right = b.sourceRef ?? b.id;
    return left.localeCompare(right) || a.id.localeCompare(b.id);
  });
}

/**
 * One card for one week's newsletter options. The chosen draft is ready to send only after the
 * collector applied the pick and read it back; "sent" is only HubSpot reporting it published
 * (`state === "published"`) with a publish time the collector read.
 */
export function newsletterCardModel(
  items: Item[],
  pick: NewsletterPickRow | null,
  customerId: string,
  siteId: string,
): NewsletterCard | null {
  if (!items.length) return null;
  const sorted = sortOptions(items);
  const groupKey = newsletterGroupKey(sorted[0]!);
  const title = groupTitle(sorted);
  const latestPick = pick
    ? {
        id: pick.id,
        status: pick.status,
        code: pick.resultCode ?? "",
        state: pick.resultState ?? null,
        chosenItemId: pick.itemId,
        chosenExternalId: pick.chosenExternalId,
        otherItemId: pick.otherItemId,
        otherExternalId: pick.otherExternalId,
        appliedListId: pick.appliedListId ?? null,
        otherArchivedAt: pick.otherArchivedAt ?? null,
        updatedAt: pick.updatedAt,
      }
    : null;
  const pickSucceeded = latestPick?.status === "succeeded";
  const pickActive = latestPick?.status === "pending" || latestPick?.status === "sending" || pickSucceeded;

  const raw = sorted.map((item) => ({
    item,
    label: optionLabel(item),
    subject: item.title?.trim() || "",
    previewText: item.previewText?.trim() || null,
    actionUrl: item.actionUrl ?? null,
    externalId: item.externalId?.trim() || null,
    externalUpdatedAt: item.externalUpdatedAt ?? null,
    state: item.state,
    publishedAt: item.publishedAt ?? null,
  }));

  const sentRaw =
    raw.find((option) => option.state === "published" && Boolean(option.publishedAt) && (!pickSucceeded || option.item.id === latestPick?.chosenItemId)) ??
    (!pickSucceeded ? raw.find((option) => option.state === "published" && Boolean(option.publishedAt)) : undefined) ??
    null;
  const sent = Boolean(sentRaw);
  const canPick =
    !pickSucceeded &&
    !sent &&
    raw.length === 2 &&
    raw.every((option) => option.state === "needs_you" && Boolean(option.externalId) && Boolean(option.externalUpdatedAt));

  const options: NewsletterOption[] = raw.map((option, index) => {
    const other = raw[index === 0 ? 1 : 0];
    const commandId =
      canPick && other && option.externalId && option.externalUpdatedAt && other.item.id && other.externalId && other.externalUpdatedAt
        ? newsletterPickCommandId({
            customerId,
            siteId,
            groupKey,
            chosenItemId: option.item.id,
            chosenExternalId: option.externalId,
            chosenUpdatedAt: option.externalUpdatedAt,
            otherItemId: other.item.id,
            otherExternalId: other.externalId,
            otherUpdatedAt: other.externalUpdatedAt,
          })
        : null;
    const isChosen = Boolean(pickActive && latestPick?.chosenItemId === option.item.id);
    return {
      itemId: option.item.id,
      label: option.label || (index === 0 ? "Option A" : "Option B"),
      subject: option.subject || option.item.id,
      previewText: option.previewText,
      actionUrl: option.actionUrl,
      externalId: option.externalId,
      externalUpdatedAt: option.externalUpdatedAt,
      state: option.state,
      publishedAt: option.publishedAt,
      commandId,
      isChosen,
      isSent: sentRaw?.item.id === option.item.id,
    };
  });

  const sentOption = sentRaw ? options.find((option) => option.itemId === sentRaw.item.id) ?? null : null;
  const ready = Boolean(pickSucceeded && !sent && options.some((option) => option.isChosen && option.actionUrl));
  return {
    groupKey,
    title,
    options,
    pick: latestPick,
    canPick,
    ready,
    sent,
    sentAt: sentRaw?.publishedAt ?? null,
    sentOption,
  };
}

export const NEWSLETTER_PICK_NOTE =
  "We put your subscribers on this draft and archive the other option. You still press Send in HubSpot.";
export const NEWSLETTER_SEND_NOTE = "It goes out when you press Send in HubSpot.";

const NOTICES: Record<string, NewsletterNotice> = {
  pick_queued: { tone: "calm", line: "Setting this up in HubSpot. Refresh in a moment." },
  pick_in_progress: { tone: "calm", line: "We're still setting this up in HubSpot. Refresh in a moment." },
  picked_ready: {
    tone: "good",
    line: "Ready to send. Your subscribers are on this draft and the other option is archived.",
  },
  already_picked: {
    tone: "good",
    line: "This one is already ready to send in HubSpot.",
  },
  already_chosen: {
    tone: "bad",
    line: "You already chose a different option for this week, so nothing was changed.",
  },
  stale_artifact: {
    tone: "bad",
    line: "This draft changed in HubSpot since you looked at it, so nothing was changed. Refresh to see the new version.",
  },
  draft_missing: {
    tone: "bad",
    line: "One of this week's drafts is no longer in HubSpot, so nothing was changed.",
  },
  no_subscriber_list: {
    tone: "bad",
    line: "We couldn't find the subscriber list your last sends used, so nothing was changed.",
  },
  newsletter_not_mapped: {
    tone: "bad",
    line: "This newsletter has no HubSpot portal mapped, so nothing was changed.",
  },
  hubspot_unavailable: {
    tone: "bad",
    line: "HubSpot didn't answer just now. Nothing else was changed; try again in a moment.",
  },
  hubspot_auth: {
    tone: "bad",
    line: "HubSpot didn't accept the connection, so nothing was changed.",
  },
  hubspot_refused: {
    tone: "bad",
    line: "HubSpot couldn't do that just now. Nothing else was changed.",
  },
  other_archive_failed: {
    tone: "bad",
    line: "HubSpot put your subscribers on the chosen draft, but couldn't archive the other one. Refresh in a moment.",
  },
  already_published: {
    tone: "bad",
    line: "That draft has already gone out in HubSpot, so there is nothing to pick.",
  },
  uncertain: {
    tone: "calm",
    line: "We couldn't confirm whether HubSpot applied that. We'll check it and won't apply it twice.",
  },
  wrong_customer: {
    tone: "bad",
    line: "That newsletter isn't on this account, so nothing was changed.",
  },
  wrong_site: {
    tone: "bad",
    line: "That newsletter belongs to a different site, so nothing was changed.",
  },
  invalid_action: {
    tone: "bad",
    line: "That pick isn't available for these drafts, so nothing was changed.",
  },
  command_mismatch: {
    tone: "bad",
    line: "That action doesn't match these drafts, so nothing was changed.",
  },
  in_progress: {
    tone: "calm",
    line: "We're still setting this up in HubSpot. Refresh in a moment.",
  },
};

export function newsletterNotice(code: string | null | undefined, _state?: string | null): NewsletterNotice {
  if (!code) return { tone: "calm", line: "" };
  return NOTICES[code] ?? { tone: "bad", line: "That action couldn't be used just now. Nothing was changed." };
}

export const NEWSLETTER_NOTICE_CODES = [...Object.keys(NOTICES)];
