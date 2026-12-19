/**
 * Request one granted container publish for a Wix workspace site (async).
 *
 * The dashboard records the owner's approval, mints a single-use grant for the exact commit and
 * calls the tenant's coordinator workspace (`POST {agent.baseUrl}/publish`) with the owner's
 * workspace bearer. The coordinator validates the grant and asks the sandbox Worker to accept it;
 * the Worker's Durable Object stores the grant, pauses the agent and starts
 * `bin/publish-container` in the background, answering 202. No request waits for the build,
 * release or push: the DO reports the outcome to the dashboard internal route, which records
 * commit, time, result, URL (or preview) on the grant and release rows.
 *
 * The API key never lives in the container: the gateway asks `wix-cli-api-key` for the tenant's
 * owner-created CLI key while the grant is live and keeps it only in the tenant DO's memory.
 */
import type { D1Database } from "./d1";
import { issuePublishGrant, parsePublishGrantWire, publishGrantWire, recordPublishGrantResult } from "./publish-grants";
import { readSiteAgent } from "./site-agent-api";
import type { SiteRow } from "./sites";

export type ContainerPublishSubmit = {
  accepted: boolean;
  grantId: string;
  commit: string;
  dryRun: boolean;
  detail: string | null;
};

export type ContainerPublishInput = {
  commit: string;
  dryRun?: boolean;
  proposalId?: string | null;
  reviewId?: string | null;
  releaseId?: string | null;
  createdBy?: string | null;
  timeoutMs?: number;
};

/** A request only accepts the publish; it never waits for the build, release or push (the old wait was 30 min). */
const DEFAULT_PUBLISH_ACCEPT_TIMEOUT_MS = 120_000;

type CoordinatorPublishAnswer = {
  accepted?: unknown;
  grantId?: unknown;
  state?: unknown;
  commit?: unknown;
  dryRun?: unknown;
  error?: unknown;
  detail?: unknown;
};

/**
 * Issue the grant and ask the workspace to accept it. On a 202 the grant stays `issued` (the
 * dashboard shows the release as running) until the container's result report arrives; a refusal
 * or unreachable workspace records the grant failed immediately and never leaves a release
 * running with no job behind it.
 */
export async function requestContainerPublish(
  database: D1Database,
  site: SiteRow,
  input: ContainerPublishInput,
): Promise<ContainerPublishSubmit> {
  const dryRun = Boolean(input.dryRun);
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    return {
      accepted: false,
      grantId: "",
      commit: input.commit,
      dryRun,
      detail: "This site has no workspace connected, so it cannot publish in its container.",
    };
  }
  const grant = await issuePublishGrant(database, {
    tenant: site.customer_id,
    siteId: site.id,
    commit: input.commit,
    proposalId: input.proposalId ?? null,
    reviewId: input.reviewId ?? null,
    releaseId: input.releaseId ?? null,
    createdBy: input.createdBy ?? null,
    dryRun,
  });
  const grantId = grant.id;
  let answer: CoordinatorPublishAnswer | null = null;
  let failure: string | null = null;
  try {
    const response = await fetch(`${agent.baseUrl}/publish`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${agent.token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        grant: publishGrantWire(grant),
        repository: site.code_repo ?? "",
        siteId: site.id,
        siteUrl: site.url ?? "",
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_PUBLISH_ACCEPT_TIMEOUT_MS),
    });
    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (response.status !== 202) {
      const said = parsed && typeof parsed === "object" ? (parsed as { error?: unknown; detail?: unknown }) : null;
      const code = typeof said?.error === "string" ? said.error : `HTTP ${response.status}`;
      failure = `The container publish was refused (${code.slice(0, 120)}).`;
    } else if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      failure = "The workspace returned an unreadable publish acceptance.";
    } else {
      answer = parsed as CoordinatorPublishAnswer;
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    failure = `The workspace's container could not be reached for publishing (${name}).`;
  }
  // Never trust an echoed grant: a malformed acceptance could name another tenant or commit.
  if (answer) {
    if (answer.accepted !== true) {
      failure = "The workspace did not accept the container publish.";
    } else if (typeof answer.grantId === "string" && answer.grantId.trim() && answer.grantId.trim() !== grantId) {
      failure = "The workspace accepted a different publish grant.";
    } else if (typeof answer.commit === "string" && answer.commit.trim() && answer.commit.trim() !== input.commit) {
      failure = "The workspace accepted a different commit than the one this grant approved.";
    } else if (typeof answer.dryRun === "boolean" && answer.dryRun !== dryRun) {
      failure = "The workspace accepted a different dry-run mode than the grant approved.";
    }
  }
  if (failure || !answer) {
    const detail = failure ?? "The container publish was not accepted.";
    await recordPublishGrantResult(database, { id: grantId, ok: false, detail, commit: input.commit });
    return { accepted: false, grantId, commit: input.commit, dryRun, detail };
  }
  return { accepted: true, grantId, commit: input.commit, dryRun, detail: null };
}

export { parsePublishGrantWire };
