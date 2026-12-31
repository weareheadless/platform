"use client";

import Link from "next/link";
import { useState } from "react";
import { marketRatingAction, writeFindingAction } from "@/app/c/[customerId]/site/[siteId]/feed-actions";
import { olderResearch } from "@/app/c/[customerId]/updates/actions";
import { category, eventDate, matches, researchContext, sections, suggestion, weeklyBrief, type Section } from "@/lib/market";
import type { RatingRow } from "@/lib/ratings";
import type { ResearchList, ResearchFinding } from "@/lib/research";
import { ActionButton } from "./action-button";
import { AskAbout } from "./ask-about";
import { ResearchEdit } from "./research-edit";
import styles from "./market-research.module.css";

const dates = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
function date(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : null;
}

function label(item: ResearchFinding) {
  const section = category(item);
  return section === "All" ? "Research" : section;
}

type Props = {
  customerId: string;
  siteId: string;
  first: ResearchList;
  ratings: Pick<RatingRow, "findingId" | "rating">[];
  now: number;
  writeFailed: boolean;
};

export function MarketResearch({ customerId, siteId, first, ratings, now, writeFailed }: Props) {
  const [section, setSection] = useState<Section>("All");
  const [pages, setPages] = useState<ResearchList[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const cursor = (pages.at(-1) ?? first).nextCursor;
  const byId = new Map(ratings.map(row => [row.findingId, row.rating]));
  const records = new Map<string, ResearchFinding>();
  for (const page of [first, ...pages]) {
    for (const item of page.items) if (!records.has(item.id)) records.set(item.id, item);
  }
  const items = Array.from(records.values());
  const lastRun = Math.max(0, ...items.map(item => Date.parse(item.runCompletedAt ?? "") || 0));
  const ordered = items.sort((a, b) => (Date.parse(eventDate(b) ?? b.createdAt ?? "") || 0) - (Date.parse(eventDate(a) ?? a.createdAt ?? "") || 0));
  const visible = ordered.filter(item => matches(item, section, byId.get(item.id)));
  const brief = weeklyBrief(ordered.filter(item => byId.get(item.id) !== "ignored"), now);

  async function more() {
    if (!cursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const next = await olderResearch(customerId, cursor);
      if (next.failed || next.notConfigured || next.nextCursor === cursor) setFailed(true);
      else setPages(previous => [...previous, next]);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.market}>
      <header className={styles.head}>
        <h1>Market research</h1>
        {lastRun > 0 && <span>Last research · {dates.format(lastRun)}</span>}
      </header>
      {writeFailed && <p role="alert">We couldn’t start that article. Try again from the finding.</p>}
      {first.failed ? <p role="alert">Research couldn’t load. Refresh the page to try again.</p>
        : first.notConfigured ? <p>Market research isn’t connected to this website yet.</p>
        : !items.length && !cursor ? <p>No findings yet. Your first research results will appear here.</p>
        : <>
          {section === "All" && brief.length > 0 && (
            <section className={styles.brief} aria-label="Weekly briefing">
              <h2>In brief <span>Last 7 days</span></h2>
              <div>{brief.map(item => (
                <a key={item.id} href={`#finding-${item.id}`}>
                  <small>{label(item)} ↘</small>
                  {item.implication || item.theme}
                </a>
              ))}</div>
            </section>
          )}
          <nav className={styles.filters} aria-label="Filter research">
            {sections.map(name => <button type="button" key={name} aria-pressed={section === name}
              onClick={() => setSection(name)}>{name}{name === "Saved" && ratings.some(row => row.rating === "relevant")
                ? ` (${ratings.filter(row => row.rating === "relevant").length})` : ""}</button>)}
          </nav>
          {!visible.length && <p role="status">{cursor ? "No matches in the results loaded so far." :
            section === "Saved" ? "Save a finding to keep it here." : "No results in this section."}</p>}
          {visible.map(item => {
            const rating = byId.get(item.id);
            const context = researchContext(item);
            const contradicted = item.verification?.status === "contradicted";
            const published = date(eventDate(item));
            const rate = marketRatingAction.bind(null, customerId, siteId, item.id);
            return (
              <article className={styles.story} key={item.id} id={`finding-${item.id}`}>
                <div className={styles.meta}>
                  <strong>{label(item)}</strong>
                  <span>{published || (date(item.createdAt) ? `Found ${date(item.createdAt)}` : "Date unknown")}</span>
                </div>
                <div className={styles.body}>
                  <h2>{item.theme}</h2>
                  {item.summary !== item.theme && <p>{item.summary}</p>}
                  {contradicted ? <p className={styles.warning}>The website check conflicts with this finding. Check the evidence before acting.</p>
                    : item.implication && <p className={styles.why}><strong>Why it matters</strong> {item.implication}</p>}
                  {!contradicted && suggestion(item) && <p className={styles.why}><strong>Suggested action</strong> {suggestion(item)}</p>}
                  {item.sources.length ? <details className={styles.sources}>
                    <summary>{item.sources.length} {item.sources.length === 1 ? "source" : "sources"}</summary>
                    {item.sources.map((source, index) => (
                      <div key={`${source.url}-${index}`}>
                        <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title || source.url} ↗</a>
                        <small>{[source.provider, date(source.publishedAt)].filter(Boolean).join(" · ")}</small>
                        {source.excerpt && <p>{source.excerpt}</p>}
                      </div>
                    ))}
                  </details> : <small>No direct sources supplied</small>}
                  <div className={styles.actions}>
                    <AskAbout label="Ask" question={`What does this mean for my business, and what should I do next?\n\n${context}`} />
                    {!contradicted && <>
                      <ActionButton action={writeFindingAction.bind(null, customerId, siteId, item.id)}
                        label="Draft article" busy="Starting draft…" variant="quiet" />
                      <ResearchEdit customerId={customerId} siteId={siteId}
                        instruction={`Prepare a website change for my review based on this research. Do not publish.\n\n${context}`} />
                      {item.opportunityId && <Link href={`/c/${customerId}/opportunities/${encodeURIComponent(item.opportunityId)}?marketingSite=${encodeURIComponent(siteId)}`}>View opportunity ↗</Link>}
                    </>}
                  </div>
                </div>
                <form action={rate} className={styles.manage}>
                  <button name="rating" value={rating === "relevant" ? "clear" : "relevant"} aria-pressed={rating === "relevant"}>
                    {rating === "relevant" ? "Saved ✓" : "Save"}
                  </button>
                  <button name="rating" value={rating === "ignored" ? "clear" : "ignored"}>{rating === "ignored" ? "Restore" : "Dismiss"}</button>
                </form>
              </article>
            );
          })}
          {failed && <p role="alert">Older research couldn’t load. Try again.</p>}
          {cursor && <button className="btn-quiet" disabled={loading} onClick={more}>
            {loading ? "Loading…" : `Load older research · ${items.length} of ${first.total} loaded`}
          </button>}
        </>}
    </div>
  );
}
