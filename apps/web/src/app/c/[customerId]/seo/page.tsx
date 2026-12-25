import Link from "next/link";
import "./evidence-workspace.css";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  CrawlSeoNotConfigured,
  readPlanBoard,
  type CrawlseoPlanBoard,
} from "@/lib/crawlseo";
import { SeoPlanBoard } from "@/components/seo-plan-board";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

/**
 * The board an owner works from: CrawlSEO's plan board in its own order and
 * wording. One task per job, grouped by segment; approving creates the work
 * through CrawlSEO's existing dispatch and nothing publishes before a person
 * confirms it.
 */
export default async function SeoPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{
    plan_notice?: string;
  }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;

  if (customerId === "all") {
    return (
      <>
        <header className="head">
          <h1>SEO</h1>
        </header>
        <p className="empty">Choose a customer at the top to see their plan board.</p>
      </>
    );
  }

  const database = await db();
  const [refs, customer, siteRows] = await Promise.all([
    readCrawlseoRefs(database, customerId),
    database.prepare("SELECT domain FROM customers WHERE id = ?1").bind(customerId).first<{ domain: string | null }>(),
    database.prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC").bind(customerId).all<{ id: string }>(),
  ]);
  const projectId = refs.project ?? undefined;
  const domain = customer?.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");

  if (!projectId) {
    return (
      <>
        <header className="head">
          <h1>SEO</h1>
        </header>
        <p className="empty big">
          This site isn&apos;t connected to our search research yet. When it is, your plan board lands here.
        </p>
      </>
    );
  }

  // CrawlSEO's plan board, for the site the rest of the account reads. The board is CrawlSEO's
  // own order and wording; this page renders the answer and sends decisions back.
  const siteRef = refs.site(siteRows.results?.[0]?.id ?? null);
  let board: CrawlseoPlanBoard | null = null;
  let planError: string | null = null;
  if (siteRef) {
    try {
      board = (await readPlanBoard(siteRef)).board;
    } catch (error) {
      planError = error instanceof CrawlSeoNotConfigured ? "not configured" : error instanceof Error ? error.message : String(error);
    }
  }
  const planNotice =
    query.plan_notice === "refused"
      ? "The decision could not be saved in CrawlSEO. Nothing changed here; try again."
      : query.plan_notice === "no-site"
        ? "No SEO site is connected for this account, so the decision was not sent."
        : null;

  return (
    <>
      <header className="seo-header">
        <div className="seo-title">
          <h1>SEO</h1>
          {domain ? <p className="seo-counts"><span className="seo-domain">{domain}</span></p> : null}
        </div>
        <div className="seo-tools">
          <details className="seo-legend">
            <summary aria-label="How we know">?</summary>
            <dl>
              <div><dt>Measured</dt><dd>Read from Search Console or Analytics for this site.</dd></div>
              <div><dt>Checked</dt><dd>Seen directly in the page, crawl or site configuration.</dd></div>
              <div><dt>Estimated</dt><dd>Inferred from comparable pages or queries, not this page&apos;s own numbers.</dd></div>
              <div><dt>Unconfirmed</dt><dd>A reasoned proposal that still needs measurement.</dd></div>
            </dl>
          </details>
        </div>
      </header>

      {planError ? (
        <section className="seo-plan" aria-labelledby="seo-plan-heading">
          <h2 id="seo-plan-heading">Board</h2>
          <p className="heads-up">
            We couldn&apos;t load your plan board just now. Try again in a minute.{" "}
            <span className="muted">({planError})</span>
          </p>
        </section>
      ) : board ? (
        <SeoPlanBoard customerId={customerId} board={board} notice={planNotice} />
      ) : (
        <section className="seo-plan" aria-labelledby="seo-plan-heading">
          <h2 id="seo-plan-heading">Board</h2>
          <p className="empty">No CrawlSEO site is connected for this account yet, so there is no plan to show.</p>
        </section>
      )}
    </>
  );
}
