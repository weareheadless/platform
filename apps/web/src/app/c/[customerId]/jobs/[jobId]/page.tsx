import Link from "next/link";
import { RefreshWhile } from "@/components/refresh-while";
import { ResearchAssessmentReceipt } from "@/components/content-job-research-assessment-receipt";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import {
  countOrdinaryContentJobRuns,
  plainJobReason,
  readContentJob,
  readOrdinaryContentJobRuns,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { shortTime, timeAgo } from "@/lib/format";
import { EVIDENCE_REASON_LABEL, KIND_LABEL, OUTCOME_LABEL, outcomeTone } from "@/lib/content-job-labels";
import { parseEditorialEvidenceSummary, type EditorialEvidenceCounts } from "@/lib/editorial-evidence";
import { describeSchedule } from "@/lib/content-job-schedule";
import {
  latestResearchAssessmentReceiptHref,
  loadResearchAssessmentReceipt,
} from "@/lib/content-job-research-assessment-receipt";
import { approveContentJobArtifactAction, keepWaitingOnEditorialAction, pauseContentJobAction, reconcileContentJobDeliveryAction, resumeContentJobAction, runContentJobNowAction } from "../actions";
import "@/components/operations-workspace.css";

const PER_PAGE = 20;

/**
 * Reason codes on a held, verified draft that a person may retry from the same draft: the
 * approval re-observation was transient or the service answered malformed. Terminal current
 * refusals (evidence missing, changed artifact, unpinned identity, post gone) stay hidden here;
 * the re-observation would only fail closed again.
 */
const APPROVAL_RETRY_REASONS = new Set([
  "approval_required",
  "editorial_unavailable",
  "editorial_timeout",
  "editorial_not_configured",
  "editorial_failed",
  "editorial_bad_response",
  "editorial_auth",
  "artifact_pending",
]);

export default async function JobDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; jobId: string }>;
  searchParams: Promise<{ page?: string; approval?: string; assessment?: string | string[] }>;
}) {
  const { customerId, jobId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  if (query.assessment !== undefined) {
    // Read-only exact-execution receipt: reject array/empty/foreign/all uniformly and render no
    // generic job controls. The loader checks owner/job/stage before touching proposed columns.
    const database = await db();
    const executionId = typeof query.assessment === "string" ? query.assessment : null;
    const receipt = await loadResearchAssessmentReceipt(database, customerId, jobId, executionId);
    const waiting =
      receipt.state === "available" &&
      (receipt.summary.status === "queued" || receipt.summary.status === "assessing");
    return (
      <div className="ops-workspace">
        {waiting ? <RefreshWhile ms={10000} /> : null}
        <ResearchAssessmentReceipt receipt={receipt} />
      </div>
    );
  }
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const database = await db();
  const scope = customerId === "all" ? null : customerId;
  const job = await readContentJob(database, scope, jobId);
  if (!job) notFound();
  const [runs, total, latestAssessmentHref] = await Promise.all([
    readOrdinaryContentJobRuns(database, job.id, { limit: PER_PAGE, offset: (page - 1) * PER_PAGE }),
    countOrdinaryContentJobRuns(database, job.id),
    scope ? latestResearchAssessmentReceiptHref(database, scope, job.id) : null,
  ]);
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const latest = page === 1 ? runs[0] ?? null : (await readOrdinaryContentJobRuns(database, job.id, { limit: 1, offset: 0 }))[0] ?? null;
  const ownerId = job.customerId;
  const action = latest ? plainJobReason(latest.reasonCode) : "Not run yet";

  return (
    <div className="ops-workspace">
      {page === 1 && latest?.outcome === "running" ? <RefreshWhile ms={10000} /> : null}
      {latest?.reasonCode === "owner_facts_unconfirmed" ? (
        <p><Link href={`/c/${ownerId}/settings`}>Confirm business details</Link> before choosing Run now.</p>
      ) : null}
      <header className="ops-head">
        <div>
          <p className="ops-muted"><Link href={`/c/${customerId}/jobs`}>← Jobs</Link></p>
          <h1>{job.subject ?? job.instruction}</h1>
          {job.subject ? <p className="ops-muted">{job.instruction}</p> : null}
        </div>
        <span className="ops-status" data-status={job.state === "active" ? "succeeded" : "unknown"}>{job.state}</span>
      </header>

      {latestAssessmentHref ? (
        <section className="ops-facts" aria-label="Editorial research assessment">
          <div className="ops-section-title">
            <h2>Editorial research assessment</h2>
            <Link href={latestAssessmentHref}>View assessment receipt →</Link>
          </div>
          <p className="ops-muted">
            This read-only receipt is separate from generation runs, approval and delivery.
          </p>
        </section>
      ) : null}

      {query.approval ? (
        <p className="ops-empty">
          That approval could not be used: {plainJobReason(query.approval) ?? `${query.approval.replace(/_/g, " ")}.`}
        </p>
      ) : null}

      <section className="ops-table-wrap" aria-label="Job definition">
        <table className="ops-table">
          <tbody>
            <tr><th>Kind</th><td>{KIND_LABEL[job.contentKind]}</td></tr>
            <tr><th>Destination</th><td className="ops-mono">{job.destinationRef || "None — the artifact is the result"}{job.target?.collection ? ` · ${job.target.collection}` : ""}{job.target?.entryId ? ` · entry ${job.target.entryId}` : ""}</td></tr>
            <tr><th>Schedule</th><td>{describeSchedule(job.schedule)}</td></tr>
            <tr><th>Next run</th><td>{job.nextDueAt ? `${shortTime(job.nextDueAt)} (${timeAgo(job.nextDueAt)})` : "No future run"}</td></tr>
            <tr><th>Delivery</th><td>{!job.destinationRef ? "Nothing is delivered" : job.delivery === "publish" ? "Approved publication, after approval" : "Draft only"}</td></tr>
            <tr><th>Locales</th><td>{job.locales.join(", ")}</td></tr>
            <tr><th>Definition revision</th><td>{job.revision}</td></tr>
            <tr>
              <th>Needs</th>
              <td>
                {action}
                {job.missedSlots ? ` ${job.missedSlots} scheduled time${job.missedSlots === 1 ? "" : "s"} missed, not replayed.` : ""}
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <div className="ops-action-row">
        <form action={runContentJobNowAction.bind(null, ownerId, job.id)}>
          <button className={latest && latest.outcome === "failed" && latest.reasonCode === "generation_incomplete" && latest.editorialPostId ? undefined : "ops-primary"} type="submit">
            {latest?.outcome === "running"
              ? "Running now…"
              : latest?.outcome === "failed" && latest.reasonCode === "generation_incomplete" && latest.editorialPostId
                ? "Start a new draft instead"
                : "Run now"}
          </button>
        </form>
        {job.state === "paused" ? (
          <form action={resumeContentJobAction.bind(null, ownerId, job.id)}>
            <button type="submit">Resume schedule</button>
          </form>
        ) : (
          <form action={pauseContentJobAction.bind(null, ownerId, job.id)}>
            <button type="submit">Pause schedule</button>
          </form>
        )}
      </div>
      <p className="ops-muted">Pausing stops future runs; an execution already running is not cancelled.</p>

      {latest?.reasonDetail ? (
        <section className="ops-facts" aria-label={latest.outcome === "succeeded" ? "Result" : "Latest hold or failure"}>
          <h2>{latest.outcome === "succeeded" ? "Result" : "What happened"}</h2>
          {plainJobReason(latest.reasonCode) ? <p>{plainJobReason(latest.reasonCode)}</p> : null}
          <p className="ops-muted">{latest.reasonDetail}</p>
        </section>
      ) : null}

      {latest && latest.outcome === "held" && latest.reasonCode && APPROVAL_RETRY_REASONS.has(latest.reasonCode) && latest.assessment === "verified" && !latest.approvalHash ? (
        <section className="ops-facts" aria-label="Approve delivery">
          <h2>Approve this draft for delivery</h2>
          <p className="ops-muted">
            Approval is for this exact artifact ({latest.artifactHash?.slice(0, 12) ?? "no hash"}). If the draft changes, it must be approved again.
          </p>
          <form action={approveContentJobArtifactAction.bind(null, ownerId, job.id, latest.id)}>
            <button className="ops-primary" type="submit">Approve and deliver</button>
          </form>
        </section>
      ) : null}

      {latest && latest.outcome === "failed" && latest.reasonCode === "generation_incomplete" && latest.editorialPostId ? (
        <section className="ops-facts" aria-label="Keep waiting on Editorial">
          <h2>Editorial is still writing this draft</h2>
          <p className="ops-muted">
            The execution stopped waiting, but the draft exists (post {latest.editorialPostId}). Keeping waiting reads that post; it does
            not write a second one.
          </p>
          <form action={keepWaitingOnEditorialAction.bind(null, ownerId, job.id, latest.id)}>
            <button className="ops-primary" type="submit">Keep waiting</button>
          </form>
        </section>
      ) : null}

      {latest && latest.outcome === "delivery_unknown" ? (
        <section className="ops-facts" aria-label="Check delivery">
          <h2>Check whether it reached the site</h2>
          <p className="ops-muted">The write may have happened. Checking reuses the same delivery key, so it cannot create a second entry.</p>
          <form action={reconcileContentJobDeliveryAction.bind(null, ownerId, job.id, latest.id)}>
            <button type="submit">Check delivery</button>
          </form>
        </section>
      ) : null}

      <h2>Executions</h2>
      {runs.length === 0 ? <p className="ops-empty">This job has not run yet.</p> : (
        <>
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr><th>Started</th><th>Trigger</th><th>Stage</th><th>Outcome</th><th>Reason</th><th>Finished</th></tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td className="ops-mono">{shortTime(run.createdAt)}</td>
                    <td>{run.trigger}</td>
                    <td className="ops-mono">{run.stage}</td>
                    <td><span className="ops-status" data-status={outcomeTone(run.outcome)}>{OUTCOME_LABEL[run.outcome] ?? run.outcome}</span></td>
                    <td>{plainJobReason(run.reasonCode) ?? "—"}</td>
                    <td className="ops-mono">{run.finishedAt ? shortTime(run.finishedAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ops-mobile-list">
            {runs.map((run) => (
              <article className="ops-run-card" key={run.id}>
                <div className="ops-run-card-top"><span>{shortTime(run.createdAt)} · {run.trigger}</span><span className="ops-status" data-status={outcomeTone(run.outcome)}>{OUTCOME_LABEL[run.outcome] ?? run.outcome}</span></div>
                <p className="ops-run-summary">{run.stage}</p>
                {plainJobReason(run.reasonCode) ? <p className="ops-muted">{plainJobReason(run.reasonCode)}</p> : null}
              </article>
            ))}
          </div>
        </>
      )}

      {pages > 1 ? (
        <nav className="ops-pagination" aria-label="Execution pages">
          <span>Page {page} of {pages}</span>
          <span>
            {page > 1 ? <Link href={`/c/${customerId}/jobs/${job.id}?page=${page - 1}`}>← Previous</Link> : null}
            {page < pages ? <Link href={`/c/${customerId}/jobs/${job.id}?page=${page + 1}`}>Next →</Link> : null}
          </span>
        </nav>
      ) : null}

      <h2>Artifacts and receipts</h2>
      {latest ? <RunArtifact run={latest} /> : <p className="ops-empty">Nothing has been produced yet.</p>}
      {runs.filter((run) => run.id !== latest?.id && run.localeOutputsJson).map((run) => (
        <details key={run.id}>
          <summary>Earlier draft · {shortTime(run.createdAt)}</summary>
          <RunArtifact run={run} />
        </details>
      ))}
    </div>
  );
}

function evidenceCountsText(counts: EditorialEvidenceCounts): string {
  const value = (count: number | undefined) => (count === undefined ? "unknown" : String(count));
  return `${value(counts.supported)} supported · ${value(counts.unassessed)} unassessed · ${value(counts.unsupported)} unsupported`;
}

function requestedRunLocales(definitionJson: string): string[] {
  try {
    const definition = JSON.parse(definitionJson) as { locales?: unknown; brief?: { locales?: unknown } };
    const value = Array.isArray(definition.locales) ? definition.locales : Array.isArray(definition.brief?.locales) ? definition.brief.locales : [];
    return value.filter((locale): locale is string => typeof locale === "string");
  } catch {
    return [];
  }
}

function RunArtifact({ run }: { run: ContentJobRun }) {
  const evidence = parseEditorialEvidenceSummary(run.editorialEvidenceJson, requestedRunLocales(run.definitionJson));
  const outputs = (() => {
    try {
      return JSON.parse(run.localeOutputsJson ?? "[]") as { locale: string; title: string; body: string }[];
    } catch {
      return [];
    }
  })();
  const receipt = (() => {
    if (!run.deliveryReceipt) return null;
    try {
      return JSON.parse(run.deliveryReceipt) as Record<string, unknown>;
    } catch {
      return null;
    }
  })();
  return (
    <section className="ops-facts">
      <h2>Artifact</h2>
      <dl>
        <dt>Generation key</dt><dd className="ops-mono">{run.generationKey.slice(0, 16)}…</dd>
        <dt>Evidence manifest</dt><dd className="ops-mono">{run.providerManifestId ?? "Not pinned"}</dd>
        <dt>Editorial post</dt><dd className="ops-mono">{run.editorialPostId ?? "Not submitted"}</dd>
        <dt>Artifact hash</dt><dd className="ops-mono">{run.artifactHash ?? "No artifact"}</dd>
        <dt>Assessment</dt><dd>{run.assessment ?? "Not assessed"}</dd>
        <dt>Evidence counts</dt>
        <dd>
          {evidence ? (
            <div>
              <p>Aggregate: {evidenceCountsText(evidence.aggregate)}</p>
              {evidence.assessmentReason ? (
                <p data-evidence-reason={evidence.assessmentReason}>
                  Assessment blocked: {EVIDENCE_REASON_LABEL[evidence.assessmentReason]}
                </p>
              ) : null}
              {evidence.locales.length ? (
                <ul>
                  {evidence.locales.map((locale) => (
                    <li key={locale.locale}>{locale.locale}: {evidenceCountsText(locale)}</li>
                  ))}
                </ul>
              ) : (
                <p className="ops-muted">Per-locale evidence counts not recorded.</p>
              )}
            </div>
          ) : (
            <span className="ops-muted">Evidence counts not recorded.</span>
          )}
        </dd>
        <dt>Approval</dt><dd>{run.approvalHash ? `Approved by ${run.approvalActor ?? "a person"}` : "Not approved"}</dd>
        <dt>Delivery</dt><dd>{run.externalEntryId ? `Entry ${run.externalEntryId}${run.externalRevision ? ` at revision ${run.externalRevision}` : ""}` : run.deliveryOperationKey ? "Attempted; no entry recorded" : "Not delivered"}</dd>
      </dl>
      {outputs.length ? (
        <details>
          <summary>Read draft · {outputs.map((output) => output.locale).join(", ")}</summary>
          {outputs.map((output) => (
            <div key={output.locale}>
              <h3>{output.locale}: {output.title}</h3>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{output.body}</p>
            </div>
          ))}
        </details>
      ) : null}
      {receipt ? (
        <details>
          <summary>Delivery receipt</summary>
          <pre className="ops-mono">{JSON.stringify(receipt, null, 2).slice(0, 4_000)}</pre>
        </details>
      ) : null}
    </section>
  );
}
