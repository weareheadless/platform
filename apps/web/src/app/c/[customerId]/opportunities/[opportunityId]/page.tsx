import Link from "next/link";
import { notFound } from "next/navigation";

import { renderAgentPrompt } from "@platform/prompt";

import { readAction } from "@/lib/autopilot-log";
import { requireAccess } from "@/lib/auth";
import { CrawlSeoNotConfigured, platformOf, readBrief } from "@/lib/crawlseo";
import { db } from "@/lib/db";
import { ideaEvidence, ideaKind, ideaStatus, pagePath } from "@/lib/plain";
import { readSiteForPage } from "@/lib/sites";
import { readBindings } from "@/lib/views";
import { ActionButton } from "@/components/action-button";

import { CopyPrompt } from "./copy-prompt";
import { implementIdeaAction } from "../implement-action";
import { writeArticleAction } from "../write-article-action";
import { marketingReturnValues, withMarketingReturn, type MarketingReturnQuery } from "../../marketing-return-context";
import "../../seo/evidence-workspace.css";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

/**
 * One recommendation, told once.
 *
 * The page used to open with nine sections at once — header, query table, rationale, change,
 * success, decision panel, executions, targets, copy prompt — and repeated the same story four
 * times. It now answers four questions in order, and everything technical is one disclosure
 * away: what to do, why now, what the proof is, and what happens next.
 */
export default async function IdeaPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; opportunityId: string }>;
  searchParams: Promise<MarketingReturnQuery & { kind?: string; evidence?: string; write?: string; code?: string; notice?: string }>;
}) {
  const { customerId, opportunityId } = await params;
  await requireAccess(customerId);
  // The board row carries the kind and the evidence class; the brief does not, and widening
  // the brief's contract for a label would be the wrong trade. A link from the board hands
  // them over; a link from anywhere else simply shows less.
  const from = await searchParams;
  if (customerId === "all") notFound();
  const selectedSite = from.siteId ?? from.marketingSite;
  const returnValues = marketingReturnValues(customerId, from);

  const database = await db();
  const bindings = await readBindings(database, customerId);
  const projectId = (await readCrawlseoRefs(database, customerId)).project ?? undefined;
  if (!projectId) notFound();
  const back = (
    <p className="rec-back">
      <Link href={withMarketingReturn(`/c/${customerId}/seo`, returnValues)}>← SEO recommendations</Link>
    </p>
  );

  let brief;
  try {
    brief = await readBrief(projectId, opportunityId);
  } catch (error) {
    return (
      <>
        {back}
        <h1 className="display-sm">We couldn&apos;t open this idea</h1>
        <p className="heads-up">
          Try again in a minute. <span className="muted">({error instanceof CrawlSeoNotConfigured ? "not configured" : String(error)})</span>
        </p>
      </>
    );
  }

  const [customerRow, site] = await Promise.all([
    database.prepare("SELECT name, domain FROM customers WHERE id = ?1").bind(customerId).first<{
      name: string;
      domain: string | null;
    }>(),
    readSiteForPage(database, customerId, brief.pageUrl),
  ]);
  const customer = customerRow ?? { name: customerId, domain: null };
  const prompt = renderAgentPrompt(brief, { domain: customer.domain ?? customer.name, platform: platformOf(bindings) });
  const searches = [...brief.pageQueries].sort((a, b) => b.impressions - a.impressions);
  const targetQueries = brief.queries ?? [];
  const kind = from.kind ? ideaKind(from.kind) : null;
  const evidence = ideaEvidence(from.evidence ?? null);
  const status = ideaStatus(brief.status);

  const impressions = searches.reduce((sum, query) => sum + query.impressions, 0);
  const clicks = searches.reduce((sum, query) => sum + query.clicks, 0);
  const weighted = searches.reduce((sum, query) => sum + (query.position ?? 0) * query.impressions, 0);
  const positioned = searches.reduce((sum, query) => sum + (query.position != null ? query.impressions : 0), 0);
  const position = positioned > 0 ? Math.round((weighted / positioned) * 10) / 10 : null;

  const matchesSelection = selectedSite === undefined ||
    (typeof selectedSite === "string" && selectedSite !== "" && selectedSite === selectedSite.trim() && selectedSite === site?.id);
  const run = site && matchesSelection ? await readAction(database, customerId, opportunityId, site.id) : null;
  const send = site?.status === "ready" && matchesSelection && brief.action && brief.successMeasure
    ? implementIdeaAction.bind(null, customerId, opportunityId, site.id, returnValues)
    : null;

  const whyNow = searches.length
    ? `Seen ${impressions.toLocaleString("en-GB")} times in Google${position != null ? `, usually around #${Math.round(position)}` : ""}${
        brief.pageQueryWindowDays ? ` over the last ${brief.pageQueryWindowDays} days` : ""
      }.`
    : "No measured search for this page yet.";

  return (
    <>
      <div className="rec-detail">
        <div className="rec-main">
          {back}
          <header className="rec-header">
            <div className="rec-chips">
              <span className="rec-chip">Project-wide recommendation</span>
              <span className="rec-chip" data-tone={status.tone}>{status.label}</span>
              {kind ? <span className="rec-chip">{kind.label}</span> : null}
              {evidence ? <span className="rec-chip" title={evidence.what}>{evidence.label}</span> : null}
            </div>
            <h1>{brief.title}</h1>
            {brief.pageUrl ? (
              <a className="rec-page" href={brief.pageUrl} target="_blank" rel="noreferrer">
                {brief.newPage ? "Proposed new page" : pagePath(brief.pageUrl) || brief.pageUrl}
                <span aria-hidden="true"> ↗</span>
              </a>
            ) : (
              <p className="rec-page">{brief.newPage ? "Proposed new page" : "Whole site"}</p>
            )}
          </header>

          <section className="rec-card rec-do" aria-labelledby="rec-do-title">
            <span className="rec-label" id="rec-do-title">Do this</span>
            {brief.action ? (
              brief.action.length > 260 ? (
                <>
                  <p className="rec-action">{brief.action.slice(0, 260).trimEnd()}…</p>
                  <details className="rec-more">
                    <summary>Read the full change</summary>
                    <p>{brief.action}</p>
                  </details>
                </>
              ) : (
                <p className="rec-action">{brief.action}</p>
              )
            ) : (
              <p className="rec-action rec-missing">No change has been recorded for this recommendation yet.</p>
            )}
            {site ? <p className="rec-note">Editor destination: <strong>{site.domain || site.url || site.name || site.id}</strong></p> : null}
            <div className="rec-do-actions">
              {send ? (
                <ActionButton action={send} label="Send to site editor" busy="Checking this recommendation…" />
              ) : null}
              <a className="btn-quiet" href="#developer-instructions">
                Copy instructions
              </a>
              <ActionButton
                action={writeArticleAction.bind(null, customerId, opportunityId, returnValues)}
                label="Write the article"
                busy="Writing the article…"
                variant="quiet"
              />
            </div>
            {from.write === "unavailable" ? (
              <p className="rec-note" role="status">
                {from.code === "editorial_tenant_unmapped"
                  ? "No Editorial tenant is issued to this account yet, so nothing can be written. That is a setup step, not something to retry."
                  : `The article could not be started (${from.code || "unknown reason"}).`}
              </p>
            ) : null}
            {from.notice === "destination-changed" || from.notice === "no-site" ? (
              <p className="rec-note" role="status">The editor destination changed or is no longer available. Nothing was sent.</p>
            ) : null}
            {!site ? (
              <p className="rec-note">This recommendation doesn&apos;t match exactly one website on this account. Copy the instructions for your editor.</p>
            ) : !matchesSelection ? (
              <p className="rec-note">Select the destination website in SEO before sending this recommendation.</p>
            ) : site.status !== "ready" ? (
              <p className="rec-note">This action is available when the site is online.</p>
            ) : !brief.action || !brief.successMeasure ? (
              <p className="rec-note">
                This isn&apos;t ready to send: {!brief.action ? "the change" : "the success measure"} is missing.
              </p>
            ) : null}
            {run?.verdict === "held" ? (
              <div className="rec-held">
                <b>Waiting on you.</b> {run.question || run.reason || "One thing is needed before this can be sent."}
                {site && run.site_id === site.id && matchesSelection ? (
                  <><Link href={`/c/${customerId}/site/${site.id}/edit`}>Answer in site conversation</Link>
                    <p>Then return here and select “Send to site editor” to review it again.</p></>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="rec-card rec-why" aria-labelledby="rec-why-title">
            <span className="rec-label" id="rec-why-title">Why</span>
            <dl className="rec-why-rows">
              <div>
                <dt>Measured now</dt>
                <dd>{whyNow}</dd>
              </div>
              <div>
                <dt>Why it was flagged</dt>
                <dd>
                  {brief.rationale ? (
                    brief.rationale.length > 280 ? (
                      <>
                        {brief.rationale.slice(0, 280).trimEnd()}…
                        <details className="rec-more">
                          <summary>Read the full rationale</summary>
                          <p>{brief.rationale}</p>
                        </details>
                      </>
                    ) : (
                      brief.rationale
                    )
                  ) : (
                    "Not recorded."
                  )}
                </dd>
              </div>
              <div>
                <dt>What we&apos;ll see</dt>
                <dd>{brief.successMeasure ?? "Not recorded."}</dd>
              </div>
            </dl>
          </section>

          <section className="rec-card rec-proof" aria-labelledby="rec-proof-title">
            <span className="rec-label" id="rec-proof-title">Proof</span>
            <div className="rec-proof-stats">
              <div>
                <b>{searches.length ? impressions.toLocaleString("en-GB") : "—"}</b>
                <span>impressions</span>
              </div>
              <div>
                <b>{searches.length ? clicks.toLocaleString("en-GB") : "—"}</b>
                <span>clicks</span>
              </div>
              <div>
                <b>{position != null ? `#${Math.round(position)}` : "—"}</b>
                <span>position</span>
              </div>
            </div>
            <p className="rec-source">
              Google Search Console · page total{brief.pageQueryWindowDays ? ` · last ${brief.pageQueryWindowDays} days` : ""}
            </p>
            {searches.length ? (
              <details className="rec-queries">
                <summary>See all {brief.pageQueryCount > searches.length ? brief.pageQueryCount.toLocaleString("en-GB") : searches.length} queries</summary>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Search</th>
                        <th className="num">Impressions</th>
                        <th className="num">Clicks</th>
                        <th className="num">Position</th>
                      </tr>
                    </thead>
                    <tbody>
                      {searches.slice(0, 8).map((query) => (
                        <tr key={query.query}>
                          <td>“{query.query}”</td>
                          <td className="num">{query.impressions.toLocaleString("en-GB")}</td>
                          <td className="num">{query.clicks.toLocaleString("en-GB")}</td>
                          <td className="num">{query.position != null ? `#${query.position.toFixed(1)}` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {brief.pageQueryCount > 8 ? (
                  <p className="rec-note">Showing the eight heaviest. The rest are in the brief below.</p>
                ) : null}
                {targetQueries.length ? (
                  <p className="rec-targets">
                    Named by the recommendation: {targetQueries.map((query) => `“${query}”`).join(", ")}.
                  </p>
                ) : null}
              </details>
            ) : (
              <p className="rec-note">
                {evidence?.what ?? "No measured search query is attached to this page yet."}
              </p>
            )}
          </section>

          <section className="rec-card rec-next" aria-labelledby="rec-next-title">
            <span className="rec-label" id="rec-next-title">What happens next</span>
            <ol className="rec-steps">
              <li>
                <b>Check</b>
                <span>We check the change against your business and this page.</span>
              </li>
              <li>
                <b>Send</b>
                <span>Your site editor gets one instruction.</span>
              </li>
              <li>
                <b>Verify</b>
                <span>We check the live page after it goes out.</span>
              </li>
            </ol>
            <p className="rec-note">If the check can&apos;t verify it, nothing is sent.</p>
          </section>

          {brief.executions.length ? (
            <details className="rec-disclosure rec-history">
              <summary>Previous attempts ({brief.executions.length})</summary>
              <ul>
                {brief.executions.map((execution, index) => (
                  <li key={execution.id ?? `${execution.createdAt ?? "undated"}-${index}`}>
                    <span className="rec-execution-when">{execution.createdAt?.slice(0, 10) ?? "Undated"}</span>
                    <span className="rec-execution-who">{execution.executorId ?? execution.executorKind ?? "Someone"}</span>
                    {execution.resultingStatus ? <span className="rec-execution-status">{ideaStatus(execution.resultingStatus).label}</span> : null}
                    {execution.note ? <p>{execution.note}</p> : null}
                    {execution.deployedUrl ? (
                      <a href={execution.deployedUrl} target="_blank" rel="noreferrer">See the page ↗</a>
                    ) : execution.pullRequestUrl ? (
                      <a href={execution.pullRequestUrl} target="_blank" rel="noreferrer">See the change ↗</a>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <details className="rec-disclosure rec-dev" id="developer-instructions">
            <summary>Instructions for a developer</summary>
            <p className="rec-note">Copy a detailed brief for your developer or AI assistant. This does not change your site.</p>
            <CopyPrompt text={prompt} />
          </details>
        </div>

        <aside className="rec-rail" aria-label="This recommendation">
          <div className="rec-rail-status">
            <span className="rec-label">Status</span>
            <strong data-tone={status.tone}>{status.label}</strong>
          </div>
          <div className="rec-rail-check">
            <span className="rec-label">Latest check</span>
            <p>
              {!site || !matchesSelection
                ? "Select the destination website to see its checks."
                : !run
                ? "Not checked yet."
                : run.verdict === "held"
                  ? `Waiting on you · ${run.created_at.slice(0, 10)}`
                  : run.verdict === "failed"
                    ? `The check didn't finish · ${run.created_at.slice(0, 10)}`
                    : run.verdict === "refused"
                      ? `Not sent · ${run.created_at.slice(0, 10)}`
                      : run.verdict === "adapted"
                        ? `Sent, with wording changed · ${run.created_at.slice(0, 10)}`
                        : `Sent to your site editor · ${run.created_at.slice(0, 10)}`}
            </p>
          </div>
          {run && (run.status === "verified" || run.status === "corrected") ? (
            <p className="rec-rail-verified">
              Checked after it went live. {run.verification}
              {run.status === "corrected" ? " It was wrong, so the autopilot corrected it." : ""}
            </p>
          ) : null}
          {run && run.status === "unresolved" ? (
            <p className="rec-rail-verified">
              It went live, but the check found a problem. {run.verification || "The result is not right."}
            </p>
          ) : null}
          {site && matchesSelection ? (
            <Link className="btn-quiet" href={`/c/${customerId}/site/${site.id}/edit`}>
              Review site conversation
            </Link>
          ) : null}
          <p className="rec-note">The check may adapt or stop the change. Nothing is sent if it can&apos;t verify the recommendation.</p>
        </aside>
      </div>
    </>
  );
}
