import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { ItemCard } from "@/components/item-card";
import { requireAccess } from "@/lib/auth";
import { countByKind, countItems, needsByCustomer, readItems, readLinkProblems, type Item } from "@/lib/content";
import { listOpportunities, type OpportunityRow } from "@/lib/crawlseo";
import { db, isoDaysAgo } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { LANES, dayLabel, friendlySchedule, pagePath, plural } from "@/lib/plain";
import { readBindings, readCustomer, readLanes, readRuns, type RunRow } from "@/lib/views";

const PUBLISHED_DAYS = 30;

type WebsiteWork = { todo: OpportunityRow[]; todoTotal: number; done: OpportunityRow[]; doneTotal: number; error?: string };

async function websiteWork(projectId: string | undefined): Promise<WebsiteWork | null> {
  if (!projectId) return null;
  try {
    const [ready, delivered] = await Promise.all([
      listOpportunities(projectId, { limit: 40, status: "detected" }),
      listOpportunities(projectId, { limit: 4, status: "delivered" }),
    ]);
    const todo = ready.items.filter((row) => row.decisionReady);
    return { todo: todo.slice(0, 4), todoTotal: todo.length, done: delivered.items, doneTotal: delivered.total };
  } catch (error) {
    // Say the website data could not be read; an empty block would read as "nothing to do".
    return { todo: [], todoTotal: 0, done: [], doneTotal: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

type Task = {
  key: string;
  icon: string;
  tone: "act" | "problem" | "info";
  title: string;
  why: string;
  cta: { label: string; href: string; external?: boolean };
  choices?: Item[];
  details?: string[];
};

function TaskRow({ task, index }: { task: Task; index: number }) {
  return (
    <li className="task" data-tone={task.tone} style={{ animationDelay: `${index * 60}ms` }}>
      <span className="task-icon">
        <Icon name={task.icon} size={22} />
      </span>
      <div className="task-text">
        <h3>{task.title}</h3>
        <p>{task.why}</p>
        {task.choices?.length ? (
          <ul className="choices">
            {task.choices.map((choice, position) => (
              <li key={choice.id}>
                <span className="choice-letter">{String.fromCharCode(65 + position)}</span>
                <span className="choice-subject">{choice.title}</span>
                {choice.actionUrl ? (
                  <a className="btn btn-small" href={choice.actionUrl} target="_blank" rel="noreferrer">
                    Open in HubSpot
                    <span className="btn-arrow">
                      <Icon name="arrow" size={12} />
                    </span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {task.details?.length ? (
          <details className="tech">
            <summary>Details</summary>
            <ul>
              {task.details.map((line, position) => (
                <li key={position}>{line}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      {task.choices?.length ? null : (
        <Link className="btn" href={task.cta.href} target={task.cta.external ? "_blank" : undefined}>
          {task.cta.label}
          <span className="btn-arrow">
            <Icon name="arrow" size={14} />
          </span>
        </Link>
      )}
    </li>
  );
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function headline(count: number, problems: number): { lead: string; accent: string; tail: string } {
  if (count === 0) return { lead: "You're all ", accent: "caught up", tail: "." };
  if (count === 1) return { lead: "", accent: "One thing", tail: problems ? " needs a look." : " needs you." };
  return { lead: "", accent: `${count} things`, tail: " need you." };
}

export default async function TodayPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  const database = await db();
  const all = customerId === "all";
  const customer = all ? null : await readCustomer(database, customerId);
  if (!all && !customer) notFound();
  const scope = all ? null : customerId;

  const [newsletters, waitingByKind, published, comingUp, counts, lanes, failedCycles, bindings, brokenLinks, perCustomer] = await Promise.all([
    readItems(database, { customerId: scope, states: ["needs_you"], lane: "newsletter", limit: 6 }),
    countByKind(database, scope, "needs_you"),
    readItems(database, { customerId: scope, states: ["published"], sinceIso: isoDaysAgo(PUBLISHED_DAYS), limit: 6 }),
    readItems(database, { customerId: scope, states: ["ready", "in_progress"], limit: 3 }),
    countItems(database, { customerId: scope }),
    readLanes(database, scope),
    readRuns(database, { customerId: scope, status: "failed", page: 1, perPage: 50 }),
    all ? Promise.resolve([]) : readBindings(database, customerId),
    readLinkProblems(database, scope),
    all ? needsByCustomer(database) : Promise.resolve([]),
  ]);
  const website = await websiteWork(bindings.find((binding) => binding.system === "crawlseo_project")?.value);

  // A lane cycle that failed in the last week is something to know about; older ones are history.
  const weekAgo = Date.now() - 7 * 86_400_000;
  const cycleStages = new Set(lanes.map((lane) => lane.cycleStage).filter(Boolean));
  const recentFailures: RunRow[] = failedCycles.rows.filter(
    (run) => cycleStages.has(run.stage) && Date.parse(run.startedAt ?? "") >= weekAgo,
  );

  const base = `/c/${customerId}`;
  const tasks: Task[] = [];
  if (newsletters.length) {
    tasks.push({
      key: "newsletter",
      icon: "newsletter",
      tone: "act",
      title: newsletters.length > 1 ? "Pick and send this week's newsletter" : "Send this week's newsletter",
      why:
        newsletters.length > 1
          ? `We wrote ${newsletters.length} versions in HubSpot. Open the one you like best and press send.${all ? "" : ""}`
          : "It's written and waiting in HubSpot. Open it, read it, press send.",
      cta: { label: "Open", href: `${base}/content?view=waiting` },
      choices: newsletters,
    });
  }
  if (waitingByKind.article) {
    tasks.push({
      key: "articles",
      icon: "articles",
      tone: "act",
      title: `Check ${plural(waitingByKind.article, "article", "articles")} before ${waitingByKind.article === 1 ? "it goes" : "they go"} live`,
      why: "They're written but not published yet. Each one says what it needs from you — usually a yes, or a source for a fact.",
      cta: { label: "Review", href: `${base}/content?view=waiting&lane=articles` },
    });
  }
  if (waitingByKind.social_post) {
    tasks.push({
      key: "social",
      icon: "social",
      tone: "act",
      title: `${plural(waitingByKind.social_post, "social post is", "social posts are")} on hold`,
      why: "Something in them couldn't be confirmed, so they weren't posted. Have a look and decide what to keep.",
      cta: { label: "See posts", href: `${base}/content?view=waiting&lane=social` },
    });
  }
  if (brokenLinks.length) {
    tasks.push({
      key: "links",
      icon: "link",
      tone: "problem",
      title: `${plural(brokenLinks.length, "published link no longer works", "published links no longer work")} properly`,
      why: "People who click them land on your homepage instead of the article they wanted.",
      cta: { label: "See which", href: `${base}/content?view=published&lane=articles` },
      details: brokenLinks.map((item) => `${item.linkUrl} → ${item.linkLocation ?? item.linkStatus}`),
    });
  }
  if (recentFailures.length) {
    const lanesHit = [...new Set(recentFailures.map((run) => LANES[run.lane]?.name.toLowerCase() ?? run.lane))];
    tasks.push({
      key: "failures",
      icon: "alert",
      tone: "problem",
      title: `${capital(lanesHit.join(" and "))} didn't go out ${recentFailures.length === 1 ? `on ${dayLabel(recentFailures[0]!.startedAt)}` : `${recentFailures.length} times this week`}`,
      why: "This is on our side, not something you need to fix. Nothing was posted those days.",
      cta: { label: "What happened", href: `${base}/runs/${recentFailures[0]!.id}` },
      details: recentFailures.map(
        (run) =>
          `${all && run.customerName ? `${run.customerName} · ` : ""}${dayLabel(run.startedAt)} · ${run.errorCode ?? "failed"}${run.summary && run.summary !== run.errorCode ? ` — ${run.summary}` : ""}`,
      ),
    });
  }
  if (website?.todoTotal) {
    tasks.push({
      key: "website",
      icon: "website",
      tone: "info",
      title: `${plural(website.todoTotal, "improvement", "improvements")} suggested for your website`,
      why: "Each one says which page to change, what to change, and how we'll know it worked.",
      cta: { label: "See ideas", href: `${base}/opportunities` },
    });
  }

  const urgent = tasks.filter((task) => task.tone !== "info").length;
  const title = headline(urgent, tasks.filter((task) => task.tone === "problem").length);
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

  return (
    <>
      <section className="hero">
        <p className="eyebrow">
          <span className="dot" /> {today}
          {customer?.domain ? <> · {customer.domain}</> : null}
        </p>
        <h1 className="display">
          {title.lead}
          <span className="grad">{title.accent}</span>
          {title.tail}
        </h1>
        <p className="lede">
          {urgent === 0
            ? "Nothing is waiting on you. Here's what went out and what's coming next."
            : session.role === "operator" && all
              ? "Across every customer. The most important thing is first."
              : "Start at the top. Each one takes a couple of minutes."}
        </p>
        <div className="tally">
          <Link href={`${base}/content?view=published`}>
            <b>{counts.published ?? 0}</b> published
          </Link>
          <Link href={`${base}/content?view=next`}>
            <b>{(counts.ready ?? 0) + (counts.in_progress ?? 0)}</b> coming up
          </Link>
          <Link href={`${base}/content?view=ideas`}>
            <b>{counts.approved ?? 0}</b> ideas
          </Link>
        </div>
      </section>

      {tasks.length ? (
        <ol className="tasks">
          {tasks.map((task, index) => (
            <TaskRow key={task.key} task={task} index={index} />
          ))}
        </ol>
      ) : (
        <div className="calm">
          <Icon name="check" size={28} />
          <p>Everything is running on its own. We'll put anything that needs you right here.</p>
        </div>
      )}

      {all && perCustomer.length ? (
        <section className="block">
          <header className="block-head">
            <h2>Customers</h2>
            <p>Who is waiting on a person.</p>
          </header>
          <div className="people">
            {perCustomer.map((row) => (
              <Link key={row.customerId} href={`/c/${row.customerId}/overview`} className="person" data-busy={row.needs > 0 ? "true" : undefined}>
                <span className="person-name">{row.name}</span>
                <span className="person-line">
                  {row.needs ? <b>{row.needs} waiting</b> : "Nothing waiting"} · {row.published30d} published this month
                  {row.failed ? ` · ${row.failed} didn't work` : ""}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section className="block">
        <header className="block-head">
          <h2>What went out this month</h2>
          <Link href={`${base}/content?view=published`}>See everything →</Link>
        </header>
        {published.length === 0 ? (
          <p className="empty">Nothing was published in the last {PUBLISHED_DAYS} days.</p>
        ) : (
          <div className="grid">
            {published.map((item) => (
              <ItemCard key={item.id} item={item} showCustomer={all} />
            ))}
          </div>
        )}
      </section>

      {comingUp.length ? (
        <section className="block">
          <header className="block-head">
            <h2>Coming up next</h2>
            <Link href={`${base}/content?view=next`}>See all →</Link>
          </header>
          <div className="grid">
            {comingUp.map((item) => (
              <ItemCard key={item.id} item={item} showCustomer={all} />
            ))}
          </div>
        </section>
      ) : null}

      {website ? (
        <section className="block">
          <header className="block-head">
            <h2>Your website</h2>
            <Link href={`${base}/opportunities`}>All ideas →</Link>
          </header>
          {website.error ? <p className="heads-up">We couldn't load your website data just now. Try again in a minute. ({website.error})</p> : null}
          <div className="two">
            <div className="panel">
              <h3 className="panel-title">
                <span className="count-badge">{website.todoTotal}</span> Ideas to do
              </h3>
              {website.todo.length === 0 ? (
                <p className="empty">No new ideas right now.</p>
              ) : (
                <ul className="rows">
                  {website.todo.map((row) => (
                    <li key={row.id}>
                      <Link href={`${base}/opportunities/${row.id}`}>
                        <span>{row.title}</span>
                        <small>{row.newPage ? "New page" : pagePath(row.pageUrl)}</small>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="panel">
              <h3 className="panel-title">
                <span className="count-badge" data-tone="good">{website.doneTotal}</span> Done
              </h3>
              {website.done.length === 0 ? (
                <p className="empty">Nothing finished yet.</p>
              ) : (
                <ul className="rows">
                  {website.done.map((row) => (
                    <li key={row.id}>
                      <Link href={`${base}/opportunities/${row.id}`}>
                        <span>
                          <Icon name="check" size={14} /> {row.title}
                        </span>
                        <small>{pagePath(row.pageUrl)}</small>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      ) : null}

      <section className="block">
        <header className="block-head">
          <h2>{all ? "Channels" : "Your channels"}</h2>
          <Link href={`${base}/settings`}>Settings →</Link>
        </header>
        <div className="channels">
          {lanes
            .filter((lane) => all || lane.configured || lane.enabled)
            .map((lane) => {
              const copy = LANES[lane.id];
              const broken = lane.lastStatus === "failed" || lane.lastStatus === "stalled";
              return (
                <Link key={lane.id} href={`${base}/runs?lane=${lane.id}${lane.cycleStage ? `&stage=${lane.cycleStage}` : ""}`} className="channel">
                  <span className="channel-icon">
                    <Icon name={lane.id} size={20} />
                  </span>
                  <span className="channel-name">{copy?.name ?? lane.name}</span>
                  <span className="channel-what">{copy?.what ?? lane.description}</span>
                  <span className="channel-status" data-tone={broken ? "bad" : lane.lastStatus ? "good" : "calm"}>
                    <span className="dot" />
                    {lane.lastStatus
                      ? broken
                        ? `Last try didn't work · ${timeAgo(lane.lastStartedAt)}`
                        : `Working · last ran ${timeAgo(lane.lastStartedAt)}`
                      : "Not set up yet"}
                  </span>
                  {friendlySchedule(lane.scheduleText) ? (
                    <span className="channel-when">
                      <Icon name="clock" size={13} /> {friendlySchedule(lane.scheduleText)}
                    </span>
                  ) : null}
                </Link>
              );
            })}
        </div>
      </section>
    </>
  );
}
