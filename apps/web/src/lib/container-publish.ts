/**
 * The owner's press, run in the tenant's own container.
 *
 * The dashboard records the approval, mints a single-use grant for the exact commit and calls the
 * tenant's coordinator workspace (`POST {agent.baseUrl}/publish`) with the owner's workspace
 * bearer. The coordinator hands the grant to the sandbox Worker and runs `bin/publish-container`
 * in the container: checkout the granted commit into a clean directory, install, build, `wix
 * release` with placeholder session files, and push the published commit to main (all through the
 * gateway, which attaches the Wix hosting credential only under this grant). The credential
 * itself never leaves the dashboard: the gateway asks `wix-cli-token` for one access token.
 *
 * The result is recorded on the grant and the release row: commit, time, result, published URL.
 */
import type { D1Database } from "./d1";
import { issuePublishGrant, parsePublishGrantWire, publishGrantWire, recordPublishGrantResult } from "./publish-grants";
import { readSiteAgent } from "./site-agent-api";
import type { SiteRow } from "./sites";

export type ContainerPublishOutcome = {
  ok: boolean;
  url: string | null;
  commit: string | null;
  detail: string | null;
  dryRun: boolean;
  grantId: string;
  pushed?: boolean | null;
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

const DEFAULT_PUBLISH_TIMEOUT_MS = 30 * 60_000;

type CoordinatorPublishAnswer = {
  state?: unknown;
  url?: unknown;
  commit?: unknown;
  detail?: unknown;
  dryRun?: unknown;
  grantId?: unknown;
  pushed?: unknown;
};

export async function publishInContainer(
  database: D1Database,
  site: SiteRow,
  input: ContainerPublishInput,
): Promise<ContainerPublishOutcome> {
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    return {
      ok: false,
      url: null,
      commit: input.commit,
      detail: "This site has no workspace connected, so it cannot publish in its container.",
      dryRun: Boolean(input.dryRun),
      grantId: "",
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
    dryRun: Boolean(input.dryRun),
  });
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
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS),
    });
    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const said = parsed && typeof parsed === "object" ? (parsed as { error?: unknown; detail?: unknown }) : null;
      const code = typeof said?.error === "string" ? said.error : `HTTP ${response.status}`;
      failure = `The container publish was refused (${code.slice(0, 120)}).`;
    } else if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      failure = "The workspace returned an unreadable publish answer.";
    } else {
      answer = parsed as CoordinatorPublishAnswer;
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    failure = `The workspace's container could not be reached for publishing (${name}).`;
  }
  // Never trust an echoed grant: a malformed answer could name another tenant or commit.
  if (answer) {
    const state = typeof answer.state === "string" ? answer.state : "";
    if (state !== "succeeded" && state !== "failed") {
      failure = "The workspace returned an unexpected publish state.";
    } else if (typeof answer.commit === "string" && answer.commit && answer.commit !== input.commit) {
      failure = "The container reported a different commit than the one this grant approved.";
    } else if (typeof answer.dryRun === "boolean" && answer.dryRun !== Boolean(input.dryRun)) {
      failure = "The container reported a different dry-run mode than the grant approved.";
    }
  }
  const grantId = grant.id;
  if (failure || !answer) {
    const detail = failure ?? "The container publish did not answer.";
    await recordPublishGrantResult(database, { id: grantId, ok: false, detail, commit: input.commit });
    return { ok: false, url: null, commit: input.commit, detail, dryRun: Boolean(input.dryRun), grantId };
  }
  const ok = answer.state === "succeeded";
  const url = typeof answer.url === "string" && answer.url.trim() ? answer.url.trim() : null;
  const commit = typeof answer.commit === "string" && answer.commit.trim() ? answer.commit.trim() : input.commit;
  const detailRaw = typeof answer.detail === "string" && answer.detail.trim() ? answer.detail.trim() : null;
  const detail = ok ? null : detailRaw ?? "The container publish failed.";
  const pushed = typeof answer.pushed === "boolean" ? answer.pushed : null;
  await recordPublishGrantResult(database, { id: grantId, ok, detail, url, commit });
  return {
    ok,
    url,
    commit,
    detail,
    dryRun: typeof answer.dryRun === "boolean" ? answer.dryRun : Boolean(input.dryRun),
    grantId,
    pushed,
  };
}

export { parsePublishGrantWire };
