import Link from "next/link";
import { notFound } from "next/navigation";

import { renderAgentPrompt } from "@platform/prompt";

import { requireAccess } from "@/lib/auth";
import { CrawlSeoNotConfigured, platformOf, readBrief } from "@/lib/crawlseo";
import { pagePath } from "@/lib/plain";
import { readBindings } from "@/lib/views";
import { db } from "@/lib/db";

import { CopyPrompt } from "./copy-prompt";

const STATUS: Record<string, string> = {
  detected: "Idea",
  accepted: "Accepted",
  in_progress: "Being done",
  delivered: "Done",
  closed: "Closed",
  dismissed: "Set aside",
};

export default async function IdeaPage({ params }: { params: Promise<{ customerId: string; opportunityId: string }> }) {
  const { customerId, opportunityId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") notFound();

  const database = await db();
  const bindings = await readBindings(database, customerId);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  if (!projectId) notFound();
  const back = (
    <p className="back">
      <Link href={`/c/${customerId}/opportunities`}>← Website ideas</Link>
    </p>
  );

  let brief;
  try {
    brief = await readBrief(projectId, opportunityId);
  } catch (error) {
    return (
      <>
        {back}
        <h1 className="display-sm">We couldn't open this idea</h1>
        <p className="heads-up">
          Try again in a minute. <span className="muted">({error instanceof CrawlSeoNotConfigured ? "not configured" : String(error)})</span>
        </p>
      </>
    );
  }

  const customer = (await database.prepare("SELECT name, domain FROM customers WHERE id = ?1").bind(customerId).first<{
    name: string;
    domain: string | null;
  }>()) ?? { name: customerId, domain: null };
  const prompt = renderAgentPrompt(brief, { domain: customer.domain ?? customer.name, platform: platformOf(bindings) });
  const searches = [...brief.pageQueries].sort((a, b) => b.impressions - a.impressions).slice(0, 8);

  return (
    <>
      {back}
      <section className="hero hero-small">
        <p className="eyebrow">
          <span className="dot" /> {STATUS[brief.status] ?? brief.status} · {brief.newPage ? "A new page" : pagePath(brief.pageUrl) || "Whole site"}
        </p>
        <h1 className="display-sm">{brief.title}</h1>
        {brief.summary ? <p className="lede">{brief.summary}</p> : null}
      </section>

      <div className="explain">
        <section className="wide">
          <h2>What to change</h2>
          <p>{brief.action ?? "Not written down yet."}</p>
        </section>
        <section>
          <h2>How we'll know it worked</h2>
          <p>{brief.successMeasure ?? "Not written down yet."}</p>
        </section>
        {brief.pageUrl ? (
          <section>
            <h2>The page</h2>
            <p>
              <a href={brief.pageUrl} target="_blank" rel="noreferrer">
                {brief.pageUrl.replace(/^https?:\/\//, "")} ↗
              </a>
            </p>
          </section>
        ) : null}
      </div>

      {searches.length ? (
        <section className="block">
          <header className="block-head">
            <h2>What people search for</h2>
            <p>From Google{brief.pageQueryWindowDays ? `, last ${brief.pageQueryWindowDays} days` : ""}. "Seen" is how many times this page appeared in results.</p>
          </header>
          <ul className="searches">
            {searches.map((query) => (
              <li key={query.query}>
                <span className="search-q">“{query.query}”</span>
                <span className="search-n">seen {query.impressions.toLocaleString("en-GB")} times</span>
                {query.position != null ? <span className="search-p">usually #{Math.round(query.position)}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="block do-it">
        <header className="block-head">
          <h2>Do it yourself with an AI assistant</h2>
        </header>
        <ol className="how">
          <li>
            <b>Copy</b> the instructions below.
          </li>
          <li>
            <b>Paste</b> them into ChatGPT, Claude, or send them to whoever edits your site.
          </li>
          <li>
            <b>Come back later.</b> We measure the result on Google ourselves.
          </li>
        </ol>
        <CopyPrompt text={prompt} />
      </section>
    </>
  );
}
