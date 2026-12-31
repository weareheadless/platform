"use client";

/**
 * The six Marketing views in the production state: operational records only, no strategy review.
 * Nothing here substitutes the business profile for a strategy or invents specialist activity;
 * a missing review is stated with what is known about it.
 */
import { RouteLink } from "./Shell";
import type { MkCount, MkProduction, MkWork } from "./Marketing";
import {
  MkActionLink,
  MkBack,
  MkCard,
  MkCta,
  MkFacts,
  MkGrid,
  MkHead,
  MkKicker,
  MkLink,
  MkLinks,
  MkPill,
  MkStatusPath,
} from "./MarketingParts";

type Go = (page: string) => void;
type P = { p: MkProduction; go: Go };

/* ------------------------------------------------------------------ Briefing */

export function BriefingView({ p, go }: P) {
  const nothing = !p.decision && !p.failure && !p.research;
  return (
    <>
      <MkHead small kicker={`${p.dateLine} · ${p.scope}`} title="Marketing brief." />
      <div className="mk-first">
        {p.decision ? (
          <MkCard tone="decision" label="Decision waiting for you">
            <MkKicker>{p.decision.source}</MkKicker>
            <h2 className="mk-h2">{p.decision.headline}</h2>
            <p className="mk-safe">{p.decision.safety}</p>
            <MkCta a={p.decision.primary} go={go} />
          </MkCard>
        ) : null}
        {p.failure ? (
          <MkCard tone="fail" label="Failed work">
            <MkKicker tone="fail">{p.failure.source}</MkKicker>
            <h2 className="mk-h2">{p.failure.headline}</h2>
            <p className="mk-meta">{p.failure.schedule}</p>
            <MkActionLink a={p.failure.primary} go={go} />
          </MkCard>
        ) : null}
        {p.research ? (
          <MkCard tone="info" label="Research and review status">
            <h2 className="mk-h3">{p.research.headline}</h2>
            <MkActionLink a={p.research.primary} go={go} />
          </MkCard>
        ) : null}
        {nothing ? (
          <MkCard tone="quiet" label="Nothing needs you">
            <p>{p.quiet}</p>
          </MkCard>
        ) : null}
      </div>

      <MkStatusPath items={p.status} go={go} label="Marketing status" />
      <MkLinks items={p.briefLinks} go={go} />

      {p.search || p.notes ? (
        <section className="mk-rows" aria-label="Other records">
          <h2 className="mk-label">Other records · not linked to a strategy</h2>
          {p.search ? (
            <RouteLink to="marketing/search" go={go} className="mk-row">
              <span className="mk-row-kind">Search</span>
              <span className="mk-row-title">{p.search.title}</span>
              <span className="mk-row-note">{p.search.scope}</span>
            </RouteLink>
          ) : null}
          {p.notes ? (
            <RouteLink to="marketing/notes" go={go} className="mk-row">
              <span className="mk-row-kind">Conversation</span>
              <span className="mk-row-title">{p.notes.title}</span>
              <span className="mk-row-note">{p.notes.scope}</span>
            </RouteLink>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ Strategy */

export function StrategyView({ p, go }: P) {
  const g = p.reviewGap;
  return (
    <>
      <MkHead kicker="Strategy · Review state" title={g.state} />
      <MkCard label="What is known about the review">
        <MkFacts
          rows={[
            ["Review state", g.state],
            ["Last known review", g.lastKnown],
            ["What’s missing", g.missing],
            ["Next step", g.nextStep],
          ]}
        />
      </MkCard>
      <p className="mk-muted">
        The business profile and customer story are not a strategy, so they aren’t shown here. You can read and edit them
        in Settings.
      </p>
      <MkLinks items={[g.profileWhere]} go={go} />
    </>
  );
}

/* ------------------------------------------------------------------ Investigations */

export function InvestigationsView({ p, go }: P) {
  return (
    <>
      <MkHead kicker="Investigations" title="What was collected, and what was assessed." />
      <MkGrid>
        <MkCard label="Research activity">
          <MkKicker>Research activity</MkKicker>
          {p.research ? (
            <>
              <p className="mk-row-line">
                <MkPill tone="ok">Collection · {p.research.collected}</MkPill>
              </p>
              <p className="mk-muted">{p.research.collectionNote}</p>
              {p.research.items.map((s) => (
                <p key={s.headline}>
                  <b>{s.headline}</b>{" "}
                  <span className="mk-muted">
                    · {s.outlet}, source dated {s.sourceDate}
                  </span>
                </p>
              ))}
              <MkLink to="marketing/research" go={go}>
                Inspect sources
              </MkLink>
            </>
          ) : (
            <p className="mk-muted">No research collection is recorded.</p>
          )}
        </MkCard>
        <MkCard label="Specialist assessments" tone="quiet">
          <MkKicker>Specialist assessments</MkKicker>
          <p className="mk-row-line">
            <MkPill tone="wait">{p.reviewGap.state}</MkPill>
          </p>
          <p>{p.assessmentGap}</p>
          <MkLink to="marketing/strategy" go={go}>
            Review state
          </MkLink>
        </MkCard>
      </MkGrid>
    </>
  );
}

/* ------------------------------------------------------------------ Opportunities */

export function OpportunitiesView({ p, go }: P) {
  const s = p.search;
  return (
    <>
      <MkHead kicker="Opportunities" title="Director proposals and search records are kept apart." />
      <MkGrid>
        <MkCard label="Director proposals" tone="quiet">
          <MkKicker>Director proposals</MkKicker>
          <h2 className="mk-h3">None shown</h2>
          <p>{p.proposalGap}</p>
          <MkLink to="marketing/strategy" go={go}>
            Review state
          </MkLink>
        </MkCard>
        <MkCard label="Search records">
          <MkKicker>Search records · {s ? s.board.source : "none"}</MkKicker>
          {s ? (
            <>
              <h2 className="mk-h3">{s.title}</h2>
              <p className="mk-muted">{s.scope}</p>
              <Counts
                items={[
                  { label: "Open", value: s.board.open, unit: s.board.unit, source: s.board.source },
                  { label: "Ready", value: s.board.ready, unit: s.board.unit, source: s.board.source },
                ]}
              />
              <MkLink to="marketing/search" go={go}>
                Inspect search records
              </MkLink>
            </>
          ) : (
            <p className="mk-muted">No search records are connected.</p>
          )}
        </MkCard>
      </MkGrid>
    </>
  );
}

/* ------------------------------------------------------------------ Delivery */

export function Counts({ items }: { items: MkCount[] }) {
  return (
    <dl className="mk-counts">
      {items.map((c) => (
        <div key={c.label + c.source}>
          <dt>{c.label}</dt>
          <dd>
            <b className={c.value === null ? "mk-unknown" : undefined}>{c.value ?? "Unknown"}</b> {c.unit}
          </dd>
          <dd className="mk-muted">{c.source}</dd>
        </div>
      ))}
    </dl>
  );
}

export function WorkRows({ items, go }: { items: MkWork[]; go: Go }) {
  return (
    <ul className="mk-work">
      {items.map((w) => (
        <li key={w.id}>
          <RouteLink to={w.to} go={go} className="mk-work-item">
            <span className="mk-row-kind">{w.kindLabel}</span>
            <span className="mk-work-title">{w.title}</span>
            <MkPill tone={w.tone}>{w.state}</MkPill>
            <span className="mk-work-linked">{w.linked}</span>
          </RouteLink>
        </li>
      ))}
    </ul>
  );
}

export function DeliveryView({ p, go }: P) {
  return (
    <>
      <MkHead
        kicker={`Delivery · ${p.scope}`}
        title="Work recorded across the business."
        lead={p.deliveryNote}
      />
      <Counts items={p.counts} />
      <WorkRows items={p.work} go={go} />
    </>
  );
}

/* ------------------------------------------------------------------ Results */

export function ResultsView({ p, go }: P) {
  return (
    <>
      <MkHead kicker="Results" title="No measured results to show." lead={p.measurementGap} />
      <MkLinks items={[...p.resultsLinks, { label: "Check delivery", to: "marketing/delivery" }]} go={go} />
      <MkBack to="marketing" go={go}>
        Back to the brief
      </MkBack>
    </>
  );
}
