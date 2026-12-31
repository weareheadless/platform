"use client";

/**
 * Record details opened from the Marketing views: the draft choice, the failed run, collected
 * research, the search group and business notes. Each returns to where it came from.
 * Preview only: selecting a draft shows its effect locally and saves nothing; there is no retry.
 */
import { useState } from "react";
import type { MkDecision, MkFailure, MkNotes, MkResearch, MkSearchGroup } from "./Marketing";
import { MkBack, MkCard, MkFacts, MkHead, MkKicker, MkLinks } from "./MarketingParts";
import { Counts } from "./MarketingViews";

type Go = (page: string) => void;

/** What the selection panel says for a picked key. Pure: selecting never writes anything. */
export function draftChoice(d: MkDecision, picked: string | null) {
  const choice = d.options.find((o) => o.key === picked) ?? null;
  return {
    choice,
    kicker: choice ? `If you keep ${choice.key}` : "Nothing chosen yet",
    effect: choice ? choice.effect : "Select a draft to see what happens to both drafts and the recipients.",
  };
}

export function DraftsDetail({ d, go, initial = null }: { d: MkDecision; go: Go; initial?: string | null }) {
  const [picked, setPicked] = useState<string | null>(initial);
  const { choice, kicker, effect } = draftChoice(d, picked);
  return (
    <>
      <MkBack to="marketing" go={go}>
        Back to the brief
      </MkBack>
      <MkHead kicker={d.source} title={d.question} lead={d.intro} />
      <div className="mk-compare" role="group" aria-label="Drafts to compare">
        {d.options.map((o) => (
          <button
            key={o.key}
            type="button"
            aria-pressed={picked === o.key}
            className="mk-option"
            onClick={() => setPicked(o.key)}
          >
            <span className="mk-kicker">
              {o.key} / {o.author}
            </span>
            <span className="mk-option-title">{o.title}</span>
            <span className="mk-option-angle">{o.angle}</span>
            <span className="mk-option-effect">{o.effect}</span>
          </button>
        ))}
      </div>
      <MkCard tone={choice ? "decision" : "quiet"} label="What choosing does">
        <MkKicker>{kicker}</MkKicker>
        <p>{effect}</p>
        <p className="mk-safe">{d.consequence}</p>
        <button type="button" className="mk-cta" disabled aria-describedby="mk-preview-only">
          Keep {choice ? choice.key : "a draft"}
        </button>
        <p id="mk-preview-only" className="mk-muted mk-small">
          Preview only. Confirming is disabled here; nothing is saved, archived or sent.
        </p>
      </MkCard>
      {d.contextLink ? <MkLinks items={[d.contextLink]} go={go} /> : null}
    </>
  );
}

export function RunDetail({ f, go }: { f: MkFailure; go: Go }) {
  return (
    <>
      <MkBack to="marketing/delivery" go={go}>
        Back to delivery
      </MkBack>
      <MkHead kicker={f.source} title={f.title} />
      <MkCard tone="fail" label="Failed attempt">
        <MkFacts
          rows={[
            ["Attempt", f.attempt],
            ["Recorded cause", f.cause],
            ["Schedule", f.scheduleState],
            ["Next attempt", f.nextAttempt],
            ["Who acts next", f.nextActor],
          ]}
        />
        <p className="mk-safe">{f.guidance}</p>
        <p className="mk-muted mk-small">No automatic retry. This preview cannot request another attempt.</p>
      </MkCard>
      <MkLinks items={f.links} go={go} />
    </>
  );
}

export function ResearchDetail({ r, reviewed, go }: { r: MkResearch; reviewed: boolean; go: Go }) {
  return (
    <>
      <MkBack to="marketing/investigations" go={go}>
        Back to investigations
      </MkBack>
      <MkHead kicker="Research" title="Collected research" lead={reviewed ? r.reviewedNote : r.reviewState} />
      <MkCard label="Collection record">
        <MkKicker>Collection · {r.collected}</MkKicker>
        <p>{r.collectionNote}</p>
      </MkCard>
      {r.items.map((s) => (
        <MkCard key={s.headline} label={s.headline}>
          <MkKicker>
            {s.outlet} · source dated {s.sourceDate}
          </MkKicker>
          <h2 className="mk-h3">{s.headline}</h2>
          <p>{s.effect}</p>
          <p className="mk-muted mk-small">
            {s.collection ? `Gathered in: ${s.collection}` : "No record links this item to a collection run."}
          </p>
        </MkCard>
      ))}
      <MkLinks items={reviewed ? r.reviewedLinks : r.links} go={go} />
    </>
  );
}

export function SearchDetail({ s, go }: { s: MkSearchGroup; go: Go }) {
  return (
    <>
      <MkBack to="marketing/opportunities" go={go}>
        Back to opportunities
      </MkBack>
      <MkHead kicker={`Search · ${s.scope}`} title={s.title} />
      <Counts
        items={[
          { label: "Open", value: s.board.open, unit: s.board.unit, source: s.board.source },
          { label: "Ready", value: s.board.ready, unit: s.board.unit, source: s.board.source },
        ]}
      />
      <MkCard label="First recorded task">
        <MkKicker>First recorded task</MkKicker>
        <h2 className="mk-h3">{s.firstTask.question}</h2>
        <p>{s.firstTask.detail}</p>
      </MkCard>
      <MkLinks items={s.links} go={go} />
    </>
  );
}

export function NotesDetail({ n, go }: { n: MkNotes; go: Go }) {
  return (
    <>
      <MkBack to="marketing" go={go}>
        Back to the brief
      </MkBack>
      <MkHead kicker={`Conversation · ${n.scope}`} title={n.title} lead={n.body} />
      <MkLinks items={[n.link]} go={go} />
    </>
  );
}
