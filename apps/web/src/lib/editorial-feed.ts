import type { Item } from "./content";

/**
 * The owner's actions on content the Editorial gate is holding or waiting to approve.
 *
 * This module is pure: it decides which actions belong on a feed card, gives each action a
 * stable command id for the exact item version shown, and turns every result code into the
 * owner's words. The server action and the card use the same functions so the buttons, the
 * bound artifact and the explanation cannot drift apart.
 */

export type EditorialActionKind = "retry" | "cancel" | "approve";

export type EditorialActionReason = "held" | "awaiting_approval";

export type EditorialFeedAction = {
  postId: string;
  reason: EditorialActionReason;
  contentHash: string | null;
  contentRevision: number | null;
  contentLocale: string;
  /** Whether this approval publishes on the site, or leaves the article ready to go out. */
  approvalPublishes: boolean | null;
  actions: EditorialActionKind[];
  approvedHash?: string | null;
  approvedAt?: string | null;
  /** Editorial's read-back state after the approval, or the content-job delivery approval. */
  approvedState?: string | null;
  /** A platform-recorded drop that takes this item off the owner's needs-you list. */
  dropped?: {
    reason: string;
    at: string;
    resultCode: string;
    state: string | null;
  } | null;
};

export type EditorialApprovalRow = {
  postId: string;
  artifactHash: string;
  artifactRevision: number | null;
  locale: string;
  approvedAt: string;
  resultState?: string | null;
};

export type EditorialActionNotice = { itemId: string; code: string; state?: string | null };

export type EditorialDismissalRow = {
  itemId: string;
  postId: string;
  reason: string;
  resultCode: string;
  resultState?: string | null;
  at: string;
};

function localeKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * The Editorial post behind a content-ledger item, when it is one the owner can act on.
 *
 * A held social post or article offers Try again and Drop; an article awaiting approval offers
 * Approve this exact version and Drop. Anything else (published, ready social, a newsletter,
 * a page change) has no owner action here.
 */
export function editorialFeedAction(
  item: Pick<
    Item,
    "id" | "kind" | "state" | "reason" | "locale" | "source" | "sourceRef" | "editorialPostId" | "contentHash" | "contentRevision" | "contentPublish" | "jobApprovalHash"
  >,
  approvals: EditorialApprovalRow[] = [],
  dismissals: EditorialDismissalRow[] = [],
): EditorialFeedAction | null {
  if (item.kind !== "social_post" && item.kind !== "article") return null;
  if (item.state !== "needs_you" && item.state !== "failed") return null;
  const postId =
    item.source?.startsWith("editorial:")
      ? (item.sourceRef ?? "")
      : item.source === "platform:content-job"
        ? (item.editorialPostId ?? "")
        : "";
  if (!postId) return null;

  const reason = item.reason ?? "";
  const contentHash = item.contentHash?.trim() || null;
  const contentRevision = typeof item.contentRevision === "number" ? item.contentRevision : null;
  const contentLocale = localeKey(item.locale);
  const approvalPublishes = typeof item.contentPublish === "boolean" ? item.contentPublish : null;
  const approval = approvals.find(
    (row) =>
      row.postId === postId &&
      contentHash !== null &&
      row.artifactHash === contentHash &&
      (contentRevision == null || row.artifactRevision == null || row.artifactRevision === contentRevision) &&
      (!contentLocale || localeKey(row.locale) === contentLocale),
  );
  const jobApproved = item.source === "platform:content-job" && contentHash !== null && item.jobApprovalHash === contentHash;
  const dismissal = dismissals.find((row) => row.itemId === item.id && row.postId === postId);

  const withDismissal = (action: EditorialFeedAction): EditorialFeedAction => {
    if (!dismissal) return action;
    return {
      ...action,
      actions: [],
      dropped: {
        reason: dismissal.reason,
        at: dismissal.at,
        resultCode: dismissal.resultCode,
        state: dismissal.resultState ?? null,
      },
    };
  };

  // An article waiting for approval is the collector's waiting message or a job's approval hold.
  const awaitingApproval =
    item.kind === "article" &&
    item.state === "needs_you" &&
    (/waiting for approval/i.test(reason) || /^approval_required\b/i.test(reason));
  if (awaitingApproval) {
    const actions: EditorialActionKind[] = contentHash ? ["approve", "cancel"] : ["cancel"];
    return withDismissal({
      postId,
      reason: "awaiting_approval",
      contentHash,
      contentRevision,
      contentLocale,
      approvalPublishes,
      actions,
      approvedHash: approval?.artifactHash ?? (jobApproved ? contentHash : null),
      approvedAt: approval?.approvedAt ?? null,
      approvedState: approval?.resultState ?? (jobApproved ? "approved_delivery" : null),
    });
  }

  const held =
    item.state === "failed" ||
    (item.state === "needs_you" && /gate held|\bheld\b|editorial_held|artifact_held/i.test(reason));
  if (!held) return null;
  return withDismissal({
    postId,
    reason: "held",
    contentHash,
    contentRevision,
    contentLocale,
    approvalPublishes,
    actions: ["retry", "cancel"],
  });
}

/**
 * A stable command id for one action on one exact item version the owner saw.
 *
 * Deliberately a plain function of the target and its version, not a random value: a double
 * click, a browser retry and a copied form all reach the same durable command. A changed
 * artifact (or a collector update after Editorial moved) gets a new id with a new effect.
 */
export function editorialActionCommandId(input: {
  customerId: string;
  siteId: string;
  itemId: string;
  postId: string;
  action: EditorialActionKind;
  contentHash?: string | null;
  contentRevision?: number | null;
  locale?: string | null;
  stamp?: string | null;
}): string {
  const key = [
    input.customerId,
    input.siteId,
    input.itemId,
    input.postId,
    input.action,
    input.contentHash ?? "",
    input.contentRevision == null ? "" : String(input.contentRevision),
    localeKey(input.locale),
    input.stamp ?? "",
  ].join("|");
  return `ea_${stableHash(key)}`;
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

export type EditorialActionCopy = { label: string; note: string };

/** The button and the one sentence under it that says what will happen. */
export function editorialActionCopy(
  kind: EditorialActionKind,
  reason: EditorialActionReason,
  options: { publish?: boolean | null } = {},
): EditorialActionCopy {
  if (kind === "retry") {
    return {
      label: "Try again",
      note: "Editorial checks it again. Nothing goes out until it passes.",
    };
  }
  if (kind === "approve") {
    return {
      label: "Approve this version",
      note:
        options.publish === true
          ? "This publishes it on your site"
          : "It's approved and ready to go out",
    };
  }
  return {
    label: "Drop it",
    note:
      reason === "awaiting_approval"
        ? "Drops this article so it won't go out. This can't be undone."
        : "Drops this post so it won't go out. This can't be undone.",
  };
}

export type EditorialNotice = { line: string; tone: "good" | "bad" | "calm" };

const APPROVED_BY_STATE: Record<string, EditorialNotice> = {
  published: { tone: "good", line: "Editorial says this is published." },
  ready: { tone: "good", line: "Approved. It's ready to go out." },
  publishing: { tone: "good", line: "Approved. Editorial is publishing it now." },
  failed: { tone: "bad", line: "Editorial approved it, but it couldn't publish it. Refresh to see what is wrong." },
  approved_delivery: { tone: "good", line: "Approved. It's going out now." },
  queued: { tone: "good", line: "Approved. It's going out now." },
};

export function editorialApprovedNotice(state?: string | null): EditorialNotice {
  return (state && APPROVED_BY_STATE[state]) || { tone: "good", line: "Approved this exact version." };
}

const NOTICES: Record<string, EditorialNotice> = {
  retry_sent: { tone: "good", line: "Editorial will check it again. Nothing goes out until it passes." },
  already_checking: { tone: "good", line: "Editorial is already checking it again." },
  cancelled: { tone: "good", line: "Dropped. It won't go out." },
  dismissed_by_owner: { tone: "good", line: "Dropped by you. It won't go out." },
  already_cancelled: { tone: "good", line: "It's already dropped." },
  approved_publish_failed: {
    tone: "bad",
    line: "Editorial approved it, but it couldn't publish it. Refresh to see what is wrong.",
  },
  approval_hash_mismatch: {
    tone: "bad",
    line: "Editorial approved a different version than the one you looked at. We didn't try again; refresh to see the current version.",
  },
  approval_not_applied: {
    tone: "bad",
    line: "Editorial didn't finish approving this article. We didn't try again; refresh to check it.",
  },
  delivery_queue_unavailable: {
    tone: "bad",
    line: "Approved, but we couldn't send it out. Try again from Jobs.",
  },
  uncertain: {
    tone: "calm",
    line: "We couldn't confirm whether that reached Editorial. We'll check the post and won't send it again.",
  },
  stale_artifact: {
    tone: "bad",
    line: "This article changed since you looked at it. Look at the new version before approving.",
  },
  no_artifact_version: {
    tone: "bad",
    line: "There isn't an exact version to approve yet. Refresh in a moment.",
  },
  not_awaiting_approval: {
    tone: "bad",
    line: "This article isn't waiting for approval any more, so nothing was changed.",
  },
  not_held: {
    tone: "bad",
    line: "This post isn't held any more, so there's nothing to try again.",
  },
  not_cancelled: {
    tone: "bad",
    line: "Editorial kept this post as it was, so it wasn't dropped.",
  },
  not_cancellable: {
    tone: "bad",
    line: "This post can't be dropped as it is now, so nothing was changed.",
  },
  already_published: {
    tone: "bad",
    line: "This post has already gone out, so it can't be dropped.",
  },
  already_published_approve: {
    tone: "bad",
    line: "This article has already gone out, so there's nothing to approve.",
  },
  post_not_found: {
    tone: "bad",
    line: "Editorial no longer has this post, so nothing was changed.",
  },
  wrong_customer: {
    tone: "bad",
    line: "That post isn't on this account, so nothing was changed.",
  },
  wrong_site: {
    tone: "bad",
    line: "That post belongs to a different site, so nothing was changed.",
  },
  site_not_mapped: {
    tone: "bad",
    line: "This site isn't connected to Editorial, so nothing was changed.",
  },
  editorial_unavailable: {
    tone: "bad",
    line: "Editorial didn't answer just now. Nothing was changed; try again in a moment.",
  },
  editorial_auth: {
    tone: "bad",
    line: "Editorial didn't accept the platform's connection. Nothing was changed.",
  },
  editorial_refused: {
    tone: "bad",
    line: "Editorial couldn't do that just now. Nothing was changed.",
  },
  editorial_not_configured: {
    tone: "bad",
    line: "Editorial isn't connected to the platform yet, so nothing was changed.",
  },
  reason_required: {
    tone: "bad",
    line: "Add a short reason so we know why you're dropping it.",
  },
  invalid_action: {
    tone: "bad",
    line: "That action isn't available for this post, so nothing was changed.",
  },
  command_mismatch: {
    tone: "bad",
    line: "That action doesn't match this post, so nothing was changed.",
  },
  in_progress: {
    tone: "calm",
    line: "We're still checking this action. Refresh in a moment.",
  },
};

export function editorialNotice(code: string | null | undefined, state?: string | null): EditorialNotice {
  if (!code) return { tone: "calm", line: "" };
  if (code === "approved") return editorialApprovedNotice(state);
  if (code === "already_approved") {
    return state ? editorialApprovedNotice(state) : { tone: "good", line: "You already approved this exact version." };
  }
  return NOTICES[code] ?? { tone: "bad", line: "That action couldn't be used just now. Nothing was changed." };
}

export const EDITORIAL_NOTICE_CODES = [...Object.keys(NOTICES), "approved", "already_approved"];
