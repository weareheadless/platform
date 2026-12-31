"use client";

/**
 * The six Marketing views with an experimental director review, following the agency prototype's
 * hierarchy: strategy → specialist findings → proposals → delivery → results. Operational records
 * (the draft choice, the failed run) stay visible and are never joined to a proposal without a
 * recorded link. Preview only: no approvals, answers or sends.
 */
import type { MkProduction, MkProposal, MkReview, MkSpecialist } from "./Marketing";
import {
  MkActionLink,
  MkBack,
  MkBlock,
  MkCard,
  MkCta,
  MkDisclosure,
  MkGlyph,
  MkGrid,
  MkHead,
  MkKicker,
  MkLink,
  MkPill,
  MkStatusPath,
  MkTags,
  MkTile,
  MkTrail,
} from "./MarketingParts";

type Go = (page: string) => void;
type R = { r: MkReview; go: Go };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const findingCount = (r: MkReview) => r.specialists.reduce((n, s) => n + s.findings.length, 0);

function ProposalCard({ o, go }: { o: MkProposal; go: Go }) {
  return (
    <MkCard label={o.title}>
      <MkKicker tone="warm">
        {o.number} · {o.state}
      </MkKicker>
      <h2 className="mk-h3">{o.title}</h2>
      <p>{o.observation}</p>
      <MkLink to={`marketing/opportunities/${o.id}`} go={go}>
        Trace this opportunity
      </MkLink>
    </MkCard>
  );
}

/** The operational exceptions stay on the reviewed briefing too; they are separate records. */
function Exceptions({ p, go }: { p: MkProduction; go: Go }) {
  if (!p.decision && !p.failure) return null;
  return (
    <section className="mk-exceptions" aria-label="Also needs you · separate from the review">
      <h2 className="mk-label">Also in the business · not linked to this review</h2>
      <MkGrid>
        {p.decision ? (
          <MkCard tone="decision" label="Decision waiting for you">
            <MkKicker>{p.decision.source}</MkKicker>
            <h3 className="mk-h3">{p.decision.headline}</h3>
            <p className="mk-safe">{p.decision.safety}</p>
            <MkCta a={p.decision.primary} go={go} quiet />
          </MkCard>
        ) : null}
        {p.failure ? (
          <MkCard tone="fail" label="Failed work">
            <MkKicker tone="fail">{p.failure.source}</MkKicker>
            <h3 className="mk-h3">{p.failure.headline}</h3>
            <p className="mk-meta">{p.failure.schedule}</p>
            <MkActionLink a={p.failure.primary} go={go} />
          </MkCard>
        ) : null}
      </MkGrid>
    </section>
  );
}

/* ------------------------------------------------------------------ Briefing */

export function ReviewedBriefing({ r, p, go }: R & { p: MkProduction }) {
  const featured = r.proposals.find((o) => o.id === r.featured);
  const others = r.proposals.filter((o) => o.id !== r.featured);
  return (
    <>
      <MkHead kicker={r.label} title={r.objective} lead={r.rationale} />
      <MkStatusPath items={r.path} go={go} label="Review status" />
      {featured ? (
        <>
          <div className="mk-bar">
            <h2 className="mk-h2">{r.trailTitle}</h2>
            <MkLink to={`marketing/opportunities/${featured.id}`} go={go}>
              See the full case
            </MkLink>
          </div>
          <MkGrid>
            <MkCard label="Evidence and reasoning">
              <MkTrail steps={r.trail} go={go} />
            </MkCard>
            <MkCard tone="decision" label={featured.title}>
              <MkKicker tone="warm">{r.featuredLabel}</MkKicker>
              <h2 className="mk-h2">{featured.title}</h2>
              <p>{featured.change}</p>
              <MkLink to={`marketing/opportunities/${featured.id}`} go={go}>
                Evidence, owner input &amp; success test
              </MkLink>
            </MkCard>
          </MkGrid>
        </>
      ) : null}
      <h2 className="mk-h2">What else did the team consider?</h2>
      <MkGrid>
        {others.map((o) => (
          <ProposalCard key={o.id} o={o} go={go} />
        ))}
        <MkCard label={r.aside.title}>
          <MkKicker>{r.aside.label}</MkKicker>
          <h2 className="mk-h3">{r.aside.title}</h2>
          <p>{r.aside.text}</p>
          <MkLink to={r.aside.to} go={go}>
            {r.aside.link}
          </MkLink>
        </MkCard>
      </MkGrid>
      <Exceptions p={p} go={go} />
    </>
  );
}

/* ------------------------------------------------------------------ Strategy */

export function ReviewedStrategy({ r, go }: R) {
  return (
    <>
      <MkHead kicker={r.dated} title="Our proposed strategy." />
      <div className="mk-deck">
        <MkTile wide>
          <MkKicker>Commercial goal</MkKicker>
          <h2 className="mk-display">{r.objective}</h2>
          <p>{r.rationale}</p>
          <MkDisclosure summary="What the director reviewed">{r.reviewed}</MkDisclosure>
        </MkTile>
        <MkTile>
          <MkKicker>Audience</MkKicker>
          <h2 className="mk-h3">Who we want to reach</h2>
          <p>{r.audience}</p>
          <MkTags items={r.channels} />
        </MkTile>
        <MkTile>
          <MkKicker>Offer</MkKicker>
          <h2 className="mk-h3">What we’ll offer</h2>
          <p>{r.offer}</p>
          <MkLink to="marketing/opportunities" go={go}>
            Explore {r.proposals.length === 2 ? "both" : "all"} proposals
          </MkLink>
        </MkTile>
        <MkTile>
          <MkKicker>Priorities</MkKicker>
          <h2 className="mk-h3">What stays in place</h2>
          <p>{r.continuity}</p>
          <MkLink to="marketing/investigations" go={go}>
            Read the specialist reports
          </MkLink>
        </MkTile>
        <MkTile>
          <MkKicker>Measurement</MkKicker>
          <h2 className="mk-h3">How we’ll judge progress</h2>
          <p>{r.measure}</p>
          <MkLink to="marketing/results" go={go}>
            Review the success tests
          </MkLink>
        </MkTile>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Investigations */

export function ReviewedInvestigations({ r, go }: R) {
  return (
    <>
      <MkHead
        kicker={`${r.specialists.length} independent reports · ${plural(findingCount(r), "finding")}`}
        title="What the team investigated."
        lead={r.specialistsNote}
      />
      <div className="mk-deck">
        {r.specialists.map((s) => (
          <MkTile key={s.id}>
            <div className="mk-bar">
              <MkGlyph d={s.glyph} />
              <small className="mk-muted">
                {plural(s.findings.length, "finding")} · {plural(s.sourceRefs, "source reference")}
              </small>
            </div>
            <h2 className="mk-h3">{s.role}</h2>
            <p>{firstSentence(s.findings[0]?.observation ?? "")}</p>
            <div className="mk-tile-end">
              <MkDisclosure summary="Specialist’s assessment">{s.assessment}</MkDisclosure>
              <MkLink to={`marketing/investigations/${s.id}`} go={go}>
                Findings, evidence &amp; limits
              </MkLink>
            </div>
          </MkTile>
        ))}
      </div>
    </>
  );
}

function firstSentence(t: string) {
  const [head] = t.split(/(?<=\.)\s/);
  return head ?? t;
}

export function ReviewedSpecialist({ r, s, go }: R & { s: MkSpecialist }) {
  return (
    <>
      <MkBack to="marketing/investigations" go={go}>
        All investigations
      </MkBack>
      <MkHead kicker={`Specialist report · ${r.dated}`} title={s.role} lead={s.assessment} />
      {s.findings.map((f, i) => (
        <article className="mk-report" key={i}>
          <MkKicker>
            Finding {i + 1} · {plural(f.refs, "source reference")}
          </MkKicker>
          <MkBlock title="Observation">{f.observation}</MkBlock>
          <MkBlock title="Why it matters">{f.implication}</MkBlock>
          <MkBlock title="What remains uncertain">{f.uncertainty}</MkBlock>
          <p className="mk-muted">Evidence: {f.evidence}</p>
          {f.sharedWith.map((id) => {
            const o = r.proposals.find((x) => x.id === id);
            return o ? (
              <MkLink key={id} to={`marketing/opportunities/${id}`} go={go}>
                Shared evidence with proposal {o.number}
              </MkLink>
            ) : null;
          })}
        </article>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ Opportunities */

export function ReviewedOpportunities({ r, p, go }: R & { p: MkProduction }) {
  const held = r.proposals.filter((o) => o.hold);
  return (
    <>
      <MkHead kicker={`Director · ${plural(r.proposals.length, "proposal")}`} title="What’s worth testing?" />
      <MkGrid>
        {r.proposals.map((o) => (
          <ProposalCard key={o.id} o={o} go={go} />
        ))}
      </MkGrid>
      {held.length ? (
        <section className="mk-holds" aria-label="Held until a fact is confirmed">
          <h2 className="mk-label">Held until a fact is confirmed</h2>
          {held.map((o) => (
            <MkCard key={o.id} tone="quiet" label={`Hold on proposal ${o.number}`}>
              <MkKicker tone="warm">Proposal {o.number} · {o.disposition}</MkKicker>
              <p>
                <b>{o.hold?.condition}</b>
              </p>
              <p className="mk-muted">{o.hold?.reason}</p>
              <p className="mk-small mk-muted">{o.hold?.delivered}</p>
            </MkCard>
          ))}
        </section>
      ) : null}
      <p className="mk-links">
        <MkLink to="marketing/investigations" go={go}>
          Inspect all {plural(findingCount(r), "finding")}
        </MkLink>
        {p.search ? (
          <MkLink to="marketing/search" go={go}>
            Search records, kept separate
          </MkLink>
        ) : null}
      </p>
    </>
  );
}

export function ReviewedProposal({ r, o, go }: R & { o: MkProposal }) {
  const cited = r.specialists.filter((s) => o.evidence.specialists.includes(s.id));
  return (
    <>
      <MkBack to="marketing/opportunities" go={go}>
        All opportunities
      </MkBack>
      <MkHead kicker={`Proposal ${o.number} · ${o.approval}`} title={o.title} />
      <div className="mk-case">
        <div>
          <MkBlock title="What the director observed">{o.observation}</MkBlock>
          <MkBlock title="Why this move">{o.case}</MkBlock>
          <MkBlock title="Decision rationale">{o.rationale}</MkBlock>
          <MkCard label="Evidence">
            <MkKicker>Evidence · {plural(o.evidence.count, "reference")}</MkKicker>
            <p>{o.evidence.kinds}</p>
            {cited.length ? (
              <>
                <p className="mk-muted">Reports using the same sources. This does not imply endorsement.</p>
                <p className="mk-links">
                  {cited.map((s) => (
                    <MkLink key={s.id} to={`marketing/investigations/${s.id}`} go={go}>
                      {s.role}
                    </MkLink>
                  ))}
                </p>
              </>
            ) : (
              <p className="mk-muted">No shared specialist source recorded.</p>
            )}
          </MkCard>
          <MkBlock title="What the team would do">{o.change}</MkBlock>
          <MkBlock title="Your part">{o.ownerRole}</MkBlock>
          <MkBlock title="What could change this recommendation">{o.uncertainty}</MkBlock>
          <MkBlock title="Success test">{o.measure}</MkBlock>
        </div>
        <aside className="mk-case-side" aria-label="Status">
          <MkCard tone="quiet" label="Status">
            <MkKicker>Approval</MkKicker>
            <p>{o.approval}</p>
            <MkKicker>Disposition</MkKicker>
            <p>{o.disposition}</p>
            {o.hold ? (
              <>
                <MkKicker tone="warm">Held until confirmed</MkKicker>
                <p>{o.hold.condition}</p>
                <p className="mk-muted mk-small">{o.hold.delivered}</p>
              </>
            ) : null}
            <MkKicker>Delivery</MkKicker>
            <p>{o.delivery}</p>
            <p className="mk-small mk-muted">Preview only: approving is not available here.</p>
          </MkCard>
          <p className="mk-links">
            <MkLink to="marketing/results" go={go}>
              Measurement plan
            </MkLink>
            <MkLink to="marketing/delivery" go={go}>
              Delivery
            </MkLink>
          </p>
        </aside>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Delivery */

export function ReviewedDelivery({ r, p, go }: R & { p: MkProduction }) {
  return (
    <>
      <MkHead kicker="Delivery · Review scope" title={r.deliveryTitle} lead={r.deliveryText} />
      <MkGrid>
        {r.proposals.map((o) => (
          <ProposalCard key={o.id} o={o} go={go} />
        ))}
      </MkGrid>
      {r.separateActivity ? (
        <MkCard tone="fail" label="Separate business activity">
          <MkKicker tone="fail">{r.separateActivity.title}</MkKicker>
          <p>{r.separateActivity.text}</p>
          <MkLink to={r.separateActivity.to} go={go}>
            Inspect the failed run
          </MkLink>
        </MkCard>
      ) : null}
      {p.decision ? (
        <p className="mk-links">
          <MkLink to={p.decision.primary.to} go={go}>
            {p.decision.source} · separate choice
          </MkLink>
        </p>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ Results */

export function ReviewedResults({ r, go }: R) {
  return (
    <>
      <MkHead kicker={`Commercial results · ${r.dated}`} title="What would count as success?" />
      <div className="mk-deck">
        <MkTile wide>
          <MkKicker>Measurement plan</MkKicker>
          <h2 className="mk-display">{r.measureTitle}</h2>
          <p>{r.measure}</p>
          <MkTags items={[r.window]} />
          <MkLink to="marketing/delivery" go={go}>
            Check delivery status
          </MkLink>
        </MkTile>
        {r.proposals.map((o) => (
          <MkTile key={o.id}>
            <div className="mk-bar">
              <MkKicker>Proposal {o.number}</MkKicker>
              <MkPill tone="wait">No measurement recorded</MkPill>
            </div>
            <h2 className="mk-h3">{o.title}</h2>
            <MkBlock title="Success test">{o.measure}</MkBlock>
            <div className="mk-tile-end">
              <p className="mk-wait">{o.measurement}</p>
              <MkDisclosure summary="What could change the plan">{o.uncertainty}</MkDisclosure>
              <MkLink to={`marketing/opportunities/${o.id}`} go={go}>
                Trace the proposal
              </MkLink>
            </div>
          </MkTile>
        ))}
      </div>
      <p className="mk-muted mk-small">{r.footer}</p>
    </>
  );
}
