"use client";

import { useFormStatus } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Brandscript } from "@/lib/profile";

type SegmentFields = {
  /** Client-only row identity so React keeps focus on the segment being moved. */
  rowId: string;
  key: string;
  name: string;
  desire: string;
  external: string;
  internal: string;
  philosophical: string;
  villain: string;
  empathy: string;
  proof: string;
  plan: [string, string, string];
  directCta: string;
  transitionalCta: string;
  stakes: string;
  success: string;
  searchStages: string;
};

type FormState = {
  oneLiner: string;
  segments: SegmentFields[];
};

let rowSequence = 0;
const nextRowId = (): string => `segment-row-${(rowSequence += 1)}`;

function emptySegment(): SegmentFields {
  return {
    rowId: nextRowId(),
    key: "",
    name: "",
    desire: "",
    external: "",
    internal: "",
    philosophical: "",
    villain: "",
    empathy: "",
    proof: "",
    plan: ["", "", ""],
    directCta: "",
    transitionalCta: "",
    stakes: "",
    success: "",
    searchStages: "",
  };
}

function fromBrandscript(brandscript: Brandscript | null): FormState {
  if (!brandscript) return { oneLiner: "", segments: [emptySegment()] };
  return {
    oneLiner: brandscript.oneLiner,
    segments: brandscript.segments.map((segment) => ({
      rowId: nextRowId(),
      key: segment.key,
      name: segment.name,
      desire: segment.desire,
      external: segment.problem.external,
      internal: segment.problem.internal,
      philosophical: segment.problem.philosophical,
      villain: segment.villain ?? "",
      empathy: segment.empathy,
      proof: segment.proof.join("\n"),
      plan: [segment.plan[0], segment.plan[1], segment.plan[2]],
      directCta: segment.directCta,
      transitionalCta: segment.transitionalCta ?? "",
      stakes: segment.stakes,
      success: segment.success,
      searchStages: (segment.searchStages ?? []).join("\n"),
    })),
  };
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn btn-primary" type="submit" disabled={pending} aria-busy={pending}>
      {pending ? "Saving…" : label}
    </button>
  );
}

/**
 * The owner's story editor. The fields are plain questions rather than StoryBrand terms; the
 * server action turns the posted form back into the contract shape and validates it.
 */
export function BrandscriptForm({
  action,
  initialBrandscript,
  submitLabel,
  syncMessage,
  goals,
  draft,
}: {
  action: (data: FormData) => Promise<void>;
  initialBrandscript: Brandscript | null;
  submitLabel: string;
  syncMessage: string;
  goals: string[];
  draft: boolean;
}) {
  const initial = useMemo(() => fromBrandscript(initialBrandscript), [initialBrandscript]);
  const [state, setState] = useState<FormState>(initial);
  const [baseline, setBaseline] = useState(() => JSON.stringify(initial));
  const [saveMessage, setSaveMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  const [focusAfterMove, setFocusAfterMove] = useState<{ rowId: string; direction: "up" | "down" } | null>(null);
  const moveRefs = useRef(new Map<string, HTMLButtonElement>());
  const dirty = JSON.stringify(state) !== baseline;

  const update = useCallback((mutate: (current: FormState) => FormState) => {
    setState((current) => mutate(current));
  }, []);

  const updateSegment = useCallback((index: number, patch: Partial<SegmentFields>) => {
    update((current) => ({
      ...current,
      segments: current.segments.map((segment, at) => (at === index ? { ...segment, ...patch } : segment)),
    }));
  }, [update]);

  const moveSegment = useCallback((index: number, offset: -1 | 1) => {
    const moved = state.segments[index];
    const target = index + offset;
    if (!moved || target < 0 || target >= state.segments.length) return;
    update((current) => {
      const segments = [...current.segments];
      const [entry] = segments.splice(index, 1);
      if (!entry) return current;
      segments.splice(target, 0, entry);
      return { ...current, segments };
    });
    // Keep keyboard focus on the moved segment; at a boundary the same-direction button
    // becomes disabled, so hand focus to the opposite direction instead.
    const atBoundary = (target === 0 && offset === -1) || (target === state.segments.length - 1 && offset === 1);
    setFocusAfterMove({
      rowId: moved.rowId,
      direction: atBoundary ? (offset === -1 ? "down" : "up") : offset === -1 ? "up" : "down",
    });
  }, [state.segments, update]);

  useEffect(() => {
    if (!focusAfterMove) return;
    moveRefs.current.get(`${focusAfterMove.rowId}:${focusAfterMove.direction}`)?.focus();
    setFocusAfterMove(null);
  }, [focusAfterMove, state.segments]);

  const submit = useCallback(async (data: FormData) => {
    setSaveError("");
    setSaveMessage("");
    try {
      await action(data);
      setBaseline(JSON.stringify(state));
      setSaveMessage(draft ? "Story accepted and saved." : "Story saved.");
    } catch {
      setSaveError("Could not save this story. Your edits are still here; try again.");
    }
  }, [action, draft, state]);

  return (
    <form action={submit} className="brandscript-form">
      <section className="brandscript-group">
        <label>
          <span>Your story in one line</span>
          <small>The problem you solve, what you offer, and what changes for them.</small>
          <input
            name="brandscript.oneLiner"
            value={state.oneLiner}
            onChange={(event) => update((current) => ({ ...current, oneLiner: event.target.value }))}
            maxLength={500}
            required
          />
        </label>
      </section>

      <p className="brandscript-order-hint">
        Your customers are in priority order. The first is your top priority; use Move up and Move down to
        reorder them.
      </p>

      {state.segments.map((segment, index) => {
        const label = segment.name.trim() || `customer ${index + 1}`;
        const isFirst = index === 0;
        const isLast = index === state.segments.length - 1;
        return (
        <fieldset key={segment.rowId} className="brandscript-segment">
          <legend>
            <span className="brandscript-segment-heading">
              Customer {index + 1}
              {isFirst ? <span className="pill" data-tone="act">Top priority</span> : null}
            </span>
            <span className="brandscript-segment-controls">
              <button
                type="button"
                className="brandscript-move"
                disabled={isFirst}
                aria-label={isFirst
                  ? `Move ${label} up (already top priority)`
                  : `Move ${label} up to priority ${index}`}
                onClick={() => moveSegment(index, -1)}
                ref={(node) => {
                  if (node) moveRefs.current.set(`${segment.rowId}:up`, node);
                  else moveRefs.current.delete(`${segment.rowId}:up`);
                }}
              >
                Move up
              </button>
              <button
                type="button"
                className="brandscript-move"
                disabled={isLast}
                aria-label={isLast
                  ? `Move ${label} down (already lowest priority)`
                  : `Move ${label} down to priority ${index + 2}`}
                onClick={() => moveSegment(index, 1)}
                ref={(node) => {
                  if (node) moveRefs.current.set(`${segment.rowId}:down`, node);
                  else moveRefs.current.delete(`${segment.rowId}:down`);
                }}
              >
                Move down
              </button>
              {state.segments.length > 1 ? (
                <button
                  type="button"
                  className="brandscript-remove"
                  onClick={() => update((current) => ({
                    ...current,
                    segments: current.segments.filter((_, at) => at !== index),
                  }))}
                >
                  Remove this customer
                </button>
              ) : null}
            </span>
          </legend>
          <input type="hidden" name={`segments.${index}.key`} value={segment.key} />

          <label>
            <span>Who is this customer?</span>
            <small>In your own words, for example &ldquo;remote investors&rdquo; or &ldquo;first-time buyers&rdquo;.</small>
            <input
              name={`segments.${index}.name`}
              value={segment.name}
              onChange={(event) => updateSegment(index, { name: event.target.value })}
              maxLength={120}
              required
            />
          </label>

          <label>
            <span>What do they want most?</span>
            <small>The one thing they are looking for.</small>
            <input
              name={`segments.${index}.desire`}
              value={segment.desire}
              onChange={(event) => updateSegment(index, { desire: event.target.value })}
              maxLength={300}
              required
            />
          </label>

          <label>
            <span>What problem do they see?</span>
            <small>What is happening outside that they want fixed.</small>
            <textarea
              name={`segments.${index}.problem.external`}
              value={segment.external}
              onChange={(event) => updateSegment(index, { external: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label>
            <span>How does that make them feel?</span>
            <small>The worry or frustration underneath.</small>
            <textarea
              name={`segments.${index}.problem.internal`}
              value={segment.internal}
              onChange={(event) => updateSegment(index, { internal: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label>
            <span>Why does that feel wrong?</span>
            <small>What they believe should be true instead.</small>
            <textarea
              name={`segments.${index}.problem.philosophical`}
              value={segment.philosophical}
              onChange={(event) => updateSegment(index, { philosophical: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label>
            <span>What gets in their way? <small>(optional)</small></span>
            <small>A thing, a delay or a bad option — not a competitor by name.</small>
            <input
              name={`segments.${index}.villain`}
              value={segment.villain}
              onChange={(event) => updateSegment(index, { villain: event.target.value })}
              maxLength={200}
            />
          </label>

          <label>
            <span>How do you understand them?</span>
            <small>Start with &ldquo;We understand&hellip;&rdquo; and say it plainly.</small>
            <textarea
              name={`segments.${index}.empathy`}
              value={segment.empathy}
              onChange={(event) => updateSegment(index, { empathy: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label className="brandscript-wide">
            <span>Proof they can check <small>(one per line)</small></span>
            <small>Each line must be true and something a customer can check.</small>
            <textarea
              name={`segments.${index}.proof`}
              value={segment.proof}
              onChange={(event) => updateSegment(index, { proof: event.target.value })}
              rows={3}
            />
          </label>

          <div className="brandscript-plan brandscript-wide">
            <span>Your three-step plan</span>
            {([0, 1, 2] as const).map((step) => (
              <label key={step}>
                <span>Step {step + 1}</span>
                <input
                  name={`segments.${index}.plan.${step}`}
                  value={segment.plan[step]}
                  onChange={(event) => {
                    const plan = [...segment.plan] as [string, string, string];
                    plan[step] = event.target.value;
                    updateSegment(index, { plan });
                  }}
                  maxLength={300}
                  required
                />
              </label>
            ))}
          </div>

          <label>
            <span>What should they do next?</span>
            <small>Use one of your calls to action from your profile.</small>
            <input
              name={`segments.${index}.directCta`}
              value={segment.directCta}
              onChange={(event) => updateSegment(index, { directCta: event.target.value })}
              list="brandscript-goals"
              maxLength={200}
              required
            />
          </label>

          <label>
            <span>A softer next step <small>(optional)</small></span>
            <small>For readers who are not ready to contact you yet.</small>
            <input
              name={`segments.${index}.transitionalCta`}
              value={segment.transitionalCta}
              onChange={(event) => updateSegment(index, { transitionalCta: event.target.value })}
              maxLength={200}
            />
          </label>

          <label>
            <span>What do they lose if nothing changes?</span>
            <small>Keep it honest and light — the cost of waiting, not a scare.</small>
            <textarea
              name={`segments.${index}.stakes`}
              value={segment.stakes}
              onChange={(event) => updateSegment(index, { stakes: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label>
            <span>What does success look like?</span>
            <small>The result after they work with you.</small>
            <textarea
              name={`segments.${index}.success`}
              value={segment.success}
              onChange={(event) => updateSegment(index, { success: event.target.value })}
              rows={2}
              maxLength={500}
              required
            />
          </label>

          <label className="brandscript-wide">
            <span>How do they search at each stage? <small>(optional, one per line)</small></span>
            <small>What they type into search before they find you.</small>
            <textarea
              name={`segments.${index}.searchStages`}
              value={segment.searchStages}
              onChange={(event) => updateSegment(index, { searchStages: event.target.value })}
              rows={2}
            />
          </label>
        </fieldset>
        );
      })}

      <datalist id="brandscript-goals">
        {goals.map((goal) => <option key={goal} value={goal} />)}
      </datalist>

      <div className="brandscript-actions">
        {state.segments.length < 3 ? (
          <button
            type="button"
            className="btn"
            onClick={() => update((current) => ({ ...current, segments: [...current.segments, emptySegment()] }))}
          >
            Add another customer
          </button>
        ) : null}
        <SubmitButton label={submitLabel} />
        {dirty ? <span className="profile-dirty" role="status">Unsaved changes</span> : null}
        {saveMessage ? <span className="profile-saved" role="status">{saveMessage}</span> : null}
        <span className="profile-sync" role="status">{syncMessage}</span>
        {saveError ? <span className="profile-save-error" role="alert">{saveError}</span> : null}
      </div>
    </form>
  );
}
