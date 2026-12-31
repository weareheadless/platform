import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { actionState, readActions, STATE_CHIP, STATE_TEXT, type Action, type Step } from "@/lib/autopilot-log";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { shortTime } from "@/lib/format";
import { SiteChoice } from "@/components/site-choice";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { listSitesForSwitcher } from "@/lib/sites";
import "@/components/operations-workspace.css";

import { runAutopilotAction } from "./actions";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";

/**
 * The autopilot's own record: every action it decided on, why it decided it, and what it did
 * when the result was wrong.
 *
 * Nothing here is written by a model at render time — the page reads `idea_runs` and
 * `autopilot_steps`, so the story cannot drift from what happened.
 */
const FILTERS = [
  { id: "all", label: "All" },
  { id: "done", label: "Done" },
  { id: "refused", label: "Refused" },
  { id: "waiting", label: "Waiting on you" },
  { id: "failed", label: "Failed" },
] as const;

/** What the button's run came to, in the owner's words. The state is in the URL, not a model's. */
const RAN: Record<string, string> = {
  verified: "Done. It made the change and checked it — the newest action below says what.",
  corrected: "Done, after it caught its own mistake. The newest action below shows the correction.",
  implemented: "It made the change, but the second look could not be made, so it is not confirmed yet.",
  refused: "It looked at the next idea and refused it. The reason is in the newest action below.",
  held: "It needs one thing from you before it can go on. The question is in the newest action below.",
  idle: "Nothing ready to work on right now. It will pick up the next idea when CrawlSEO has one.",
  "no-site": "This account has no site we host, so there is nothing for the autopilot to change.",
  "turn-failed": "It could not finish the change. The newest action below says what the webmaster answered.",
  failed: "It could not finish. The newest action below says what happened.",
  error: "Something on our side failed. Try again in a few minutes.",
  busy: "It is already working on this account. Try again when it has finished.",
};

const STEP_LABEL: Record<Step["kind"], string> = {
  sent: "Sent to the webmaster",
  checked: "Checked the result",
  corrected: "Sent a correction",
  settled: "Settled",
};

function StepLine({ step }: { step: Step }) {
  const wrong = step.verdict === "wrong" || step.verdict === "unresolved";
  return (
    <li>
      <span className="step-kind">{STEP_LABEL[step.kind] ?? step.kind}</span>
      <span className={wrong ? "heads-up" : undefined}>{step.detail}</span>
    </li>
  );
}

function Card({ action, customerId, siteId }: { action: Action; customerId: string; siteId: string | null }) {
  const state = actionState(action);
  return (
    <article className="ops-action">
      <div className="ops-action-head">
        <div><span className="ops-kicker">RECORDED DECISION</span><h2>{action.title}</h2></div>
        <span className="ops-status" data-status={STATE_CHIP[state]}>{STATE_TEXT[state]}</span>
      </div>
      <p className="ops-action-meta">
        {shortTime(action.created_at)}
        {action.model ? ` · ${action.model}` : ""}
        {action.corrections ? ` · ${action.corrections} correction${action.corrections === 1 ? "" : "s"}` : ""}
      </p>

      <p className="ops-action-reason"><b>{action.verdict === "refused" ? "Why it refused" : action.verdict === "held" ? "Why it stopped" : "Why it did it"}</b><br />{action.reason || "Not recorded"}</p>

      {action.question ? <p className="ops-warning"><b>Asked you:</b> {action.question}</p> : null}

      {action.instruction ? (
        <details className="ops-instruction">
          <summary>Instruction sent <span>Open full text</span></summary>
          <p className="ops-break">{action.instruction}</p>
        </details>
      ) : null}

      {action.steps.length ? (
        <ol className="ops-steps">
          {action.steps.map((step, index) => (
            <StepLine key={`${step.created_at}-${index}`} step={step} />
          ))}
        </ol>
      ) : (
        <p className="ops-muted">No change was sent to the site.</p>
      )}

      <Link className="ops-action-link" href={`/c/${customerId}/opportunities/${action.opportunity_id}${siteId ? `?marketingSite=${encodeURIComponent(siteId)}` : ""}`}>Open the idea →</Link>
    </article>
  );
}

export default async function AutopilotPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ filter?: string; ran?: string; siteId?: string | string[] }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const filter = FILTERS.some((entry) => entry.id === query.filter) ? query.filter! : "all";
  const ran = query.siteId === undefined && query.ran ? RAN[query.ran] : undefined;

  const database = await db();
  if (customerId === "all") {
    return (
      <div className="ops-workspace"><header className="ops-head"><div><h1>Autopilot</h1></div></header><p className="ops-empty">Choose a customer to inspect its autopilot record.</p></div>
    );
  }

  // The original unfiltered account log owns the account-wide run control.
  let siteId: string | null = null;
  if (query.siteId !== undefined) {
    const sites = await listSitesForSwitcher(database, customerId);
    const selection = resolveDashboardSiteSelection(sites.map(site => site.id), query.siteId);
    if (!selection.ok) return <SiteChoice section="autopilot" customerId={customerId} sites={sites} />;
    siteId = selection.siteId;
  }
  const base = `/c/${encodeURIComponent(customerId)}/autopilot`;
  const filterHref = (id: string) => {
    const params = new URLSearchParams();
    if (siteId) params.set("siteId", siteId);
    if (id !== "all") params.set("filter", id);
    return params.size ? `${base}?${params}` : base;
  };
  const projectId = (await readCrawlseoRefs(database, customerId)).project ?? undefined;
  if (!projectId) {
    return (
      <div className="ops-workspace"><header className="ops-head"><div><h1>Autopilot</h1></div></header><p className="ops-empty">This account is not connected to CrawlSEO, so the autopilot has no ideas to work on.</p></div>
    );
  }

  const actions = await readActions(database, customerId, 60, siteId);
  const counts: Record<string, number> = { all: actions.length };
  for (const action of actions) counts[actionState(action)] = (counts[actionState(action)] ?? 0) + 1;
  const shown = filter === "all" ? actions : actions.filter((action) => actionState(action) === filter);

  return (
    <div className="ops-workspace">
      <header className="ops-head"><div><h1>Autopilot</h1>
        <p>{siteId ? "Latest 60 actions for this website" : "Latest 60 actions across all websites"}</p></div>
        {siteId ? <Link href={base}>All websites and account controls →</Link> : <div className="ops-run-once">
          <ActionButton
            action={runAutopilotAction.bind(null, customerId)}
            label="Run it now"
            busy="Working on your site… this can take a few minutes"
          />
        <p>Run once · processes the next available idea across all websites</p></div>}</header>

      {ran ? (
        <p className="ops-run-result">{ran}</p>
      ) : null}

      <nav className="ops-filter-tabs" aria-label="Filter autopilot outcomes">
        {FILTERS.map((entry) => (
          <Link
            key={entry.id}
            href={filterHref(entry.id)}
            aria-current={filter === entry.id ? "page" : undefined}
          >
            {entry.label}<span>{counts[entry.id] ?? 0}</span>
          </Link>
        ))}
      </nav>

      {actions.length === 0 ? (
        <p className="ops-empty">No recorded actions yet.</p>
      ) : shown.length === 0 ? (
        <p className="ops-empty">Nothing in this filter.</p>
      ) : (
        <div className="ops-actions">
          {shown.map((action) => (
            <Card key={action.id} action={action} customerId={customerId} siteId={siteId} />
          ))}
        </div>
      )}
    </div>
  );
}
