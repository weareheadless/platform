import Link from "next/link";
import { feedHref } from "@/lib/feed-links";

import { AskAbout } from "@/components/ask-about";
import { EntryExpansion } from "@/components/decision-hero";
import { Icon } from "@/components/icon";
import type { FeedEntry } from "@/lib/feed";
import { dayLabel } from "@/lib/plain";

/**
 * What is going on: everything the machine noticed, in one stream.
 *
 * Today answers "what needs you". This answers "what happened", which is a different question:
 * a finding the research read, a page whose search position moved, a post that went live, a
 * message someone left. Each row is one fact, folded to a line, and it opens where it sits —
 * the evidence, the sources, then the two ways forward: the record's own action, or the same
 * item handed to the assistant with the question already written.
 *
 * It is deliberately a stream and not a grid of cards: this is where a lot of information is
 * meant to be readable at a glance and available in detail, not where the owner is asked to act.
 */

export const UPDATE_KINDS = [
  { id: "all", label: "Everything" },
  { id: "search", label: "Search" },
  { id: "research", label: "Research" },
  { id: "site", label: "Site" },
] as const;

export type UpdateKind = (typeof UPDATE_KINDS)[number]["id"];

export function isUpdateKind(value: string | undefined): value is UpdateKind {
  return UPDATE_KINDS.some((kind) => kind.id === value);
}

/** Which part of the machine recorded the fact. One mapping, used by the counts and the rows. */
export function kindOf(entry: FeedEntry): Exclude<UpdateKind, "all"> {
  if (entry.source === "research") return "research";
  if (entry.source === "numbers") return "search";
  return "site";
}

function iconFor(entry: FeedEntry): string {
  if (entry.source === "research") return "spark";
  if (entry.source === "numbers") return "pulse";
  if (entry.source === "publish") return "check";
  if (entry.source === "message") return "send";
  return "layers";
}

const KIND_WORD: Record<Exclude<UpdateKind, "all">, string> = {
  search: "Search",
  research: "Research",
  site: "Site",
};

/** The question the assistant is handed: the owner's own item, with the facts needed to answer
 *  it, so a finding does not have to be found again before it can be discussed. */
export function questionFor(entry: FeedEntry): string {
  const title = entry.title.replace(/\s+/g, " ").trim();
  if (entry.source === "numbers") {
    const preview = entry.preview;
    const facts = preview.kind === "numbers"
      ? [
        preview.position == null ? null : `position ${Math.round(preview.position)}`,
        preview.impressions == null ? null : `${preview.impressions.toLocaleString("en-GB")} impressions`,
        preview.clicks == null ? null : `${preview.clicks.toLocaleString("en-GB")} clicks`,
      ].filter(Boolean).join(", ")
      : "";
    return `What should we do about “${title}”?${facts ? ` It measured ${facts} in the last 28 days.` : ""}`;
  }
  if (entry.source === "research") {
    const summary = entry.preview.kind === "research" ? (entry.preview.lines ?? "").trim().replace(/\s+/g, " ") : "";
    const short = summary.length > 200 ? `${summary.slice(0, 199).trimEnd()}…` : summary;
    return `Tell me more about “${title}”${short ? ` — the research summary says: “${short}”` : ""}. Is it worth acting on?`;
  }
  if (entry.source === "publish") return `How did “${title}” do?`;
  return `What should I know about “${title}”?`;
}

/** A day is the unit a person remembers; the stream is grouped by it, newest first. Two days
 *  that read the same ("Today") are one group, so the stream never repeats a heading. */
function groupByDay(entries: FeedEntry[]): { key: string; label: string; entries: FeedEntry[] }[] {
  const groups: { key: string; label: string; entries: FeedEntry[] }[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.entries.push(entry);
    else groups.push({ key: `${entry.at.slice(0, 10)}:${groups.length}`, label, entries: [entry] });
  }
  return groups;
}

export function UpdatesView({
  siteId,
  entries,
  counts,
  filter,
  base,
}: {
  siteId: string;
  entries: FeedEntry[];
  counts: Record<UpdateKind, number>;
  filter: UpdateKind;
  base: string;
}) {
  const shown = entries.filter((entry) => filter === "all" || kindOf(entry) === filter);
  const days = groupByDay(shown);
  const total = counts.all;
  const sources = (["search", "research", "site"] as const).filter((kind) => counts[kind] > 0).length;
  const siteQuery = `siteId=${encodeURIComponent(siteId)}`;

  return (
    <div className="updates">
      <header className="updates-top">
        <div>
          <h1>Updates</h1>
          <p className="updates-sub">
            {total ? `${total} ${total === 1 ? "thing" : "things"} from ${sources} ${sources === 1 ? "source" : "sources"}` : "Nothing yet"}
            {shown.length && dayLabel(entries[0]?.at ?? null) ? ` · newest: ${dayLabel(entries[0]?.at ?? null)}` : ""}
          </p>
        </div>
        <div className="updates-tools">
          <nav className="updates-filter" aria-label="Where it came from">
            {UPDATE_KINDS.map((kind) => (
              <Link
                key={kind.id}
                href={`${base}/updates?kind=${kind.id === "all" ? "activity" : kind.id}&${siteQuery}`}
                aria-current={kind.id === filter ? "page" : undefined}
              >
                {kind.label}
                {counts[kind.id] ? <span>{counts[kind.id]}</span> : null}
              </Link>
            ))}
          </nav>
          <AskAbout question="What changed this week, and what should I do about it?" label="Ask about this week" />
        </div>
      </header>

      {days.length ? (
        <div className="updates-stream">
          {days.map((day) => (
            <section className="updates-day" key={day.key} aria-label={day.label}>
              <h2 className="updates-day-head">{day.label}</h2>
              <ul className="updates-list">
                {day.entries.map((entry) => {
                  const kind = kindOf(entry);
                  const action = entry.actions[0];
                  const moved = entry.preview.kind === "numbers" && entry.preview.position != null && entry.preview.previousPosition != null
                    ? Math.round(entry.preview.previousPosition - entry.preview.position)
                    : null;
                  return (
                    <li key={entry.id}>
                      <details className="update-row" data-source={kind}>
                        <summary aria-label={`${entry.title} — open the detail`}>
                          <span className="update-mark" aria-hidden="true"><Icon name={iconFor(entry)} size={15} /></span>
                          <span className="update-main">
                            <span className="update-kicker">{entry.eyebrow?.split(" · ")[0] ?? KIND_WORD[kind]}</span>
                            <span className="update-title">{entry.title}</span>
                            {entry.why ? <span className="update-why">{entry.why}</span> : null}
                          </span>
                          {entry.proof?.[0] ? (
                            <span className="update-figure">
                              <b>{entry.proof[0].value}</b>
                              <span>{entry.proof[0].label}</span>
                              {moved !== null ? (
                                <span className="update-move" data-down={moved < 0 ? "true" : undefined}>
                                  {moved === 0 ? "held" : `${moved > 0 ? "↑" : "↓"}${Math.abs(moved)}`}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span className="update-open" aria-hidden="true">+</span>
                        </summary>
                        <div className="update-body">
                          <EntryExpansion entry={entry} base={base} showActions={false} />
                          <div className="update-ask-row">
                            <AskAbout question={questionFor(entry)} />
                            {action ? <Link className="update-link" href={action.external ? action.href : feedHref(base, action.href, siteId)}>{action.label} ↗</Link> : null}
                            {entry.rating?.rating ? <span className="update-note">Your call is kept with the finding.</span> : null}
                          </div>
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <section className="updates-empty">
          <h2>{filter === "all" ? "Nothing has come in yet." : `Nothing from ${KIND_WORD[filter].toLowerCase()} yet.`}</h2>
          <p>
            This fills as the machine reads, publishes and measures. A quiet stream is a real answer, not a missing one.
          </p>
          <Link className="quiet-link" href={`${base}/seo?${siteQuery}`}>Open the recommendations ↗</Link>
        </section>
      )}
      {days.length ? (
        <p className="updates-foot">Every line opens in place, and can be handed to the assistant with its question already written.</p>
      ) : null}
    </div>
  );
}
