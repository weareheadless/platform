/**
 * The approval queue, made operable — the vanilla port of `StudioQueue.tsx`.
 *
 * The original rendered one branch or the other from React state. The design
 * pack server-renders the open state (a complete, readable fallback) and the
 * copy for every state beside it, so the island builds the resolved block from
 * that copy and swaps it in. Without the island the queue is a still proposal
 * with two buttons that do nothing — the same as it was before React hydrated
 * it.
 *
 * See `README.md` for the exact attributes and JSON shape.
 */

type QueueState = "open" | "approved" | "declined";

type QueueCopy = {
  approve?: string;
  decline?: string;
  approved?: string;
  declined?: string;
  approvedNote?: string;
  declinedNote?: string;
  replay?: string;
};

/* The two shapes the source's `Icon` set draws for the stamp, inlined: a client
   island cannot call the pack's Astro component. */
const ICON = {
  approve: '<circle cx="12" cy="12" r="9" /><path d="m7.7 12.4 2.9 2.9 5.7-6.2" />',
  cross: '<path d="M6.2 6.2 17.8 17.8M17.8 6.2 6.2 17.8" />',
};

const iconSvg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

const show = (element: Element | null | undefined, visible: boolean) => {
  if (!(element instanceof HTMLElement)) return;
  element.hidden = !visible;
  /* `hidden` is the semantics; the inline display is the guarantee, because a
     design stylesheet may give `.queue-actions` a display of its own. */
  element.style.display = visible ? "" : "none";
};

export function mountQueue(root: HTMLElement): void {
  const card = root;

  let copy: QueueCopy = {};
  const dataEl = card.querySelector<HTMLScriptElement>("[data-studio-queue]");
  if (dataEl?.textContent) {
    try {
      copy = JSON.parse(dataEl.textContent) as QueueCopy;
    } catch {
      copy = {};
    }
  }

  const actions = card.querySelector<HTMLElement>(".queue-actions, [data-queue-actions]");
  const approve = card.querySelector<HTMLElement>(".queue-approve, [data-queue-approve]");
  const decline = card.querySelector<HTMLElement>(".queue-decline, [data-queue-decline]");
  const steps = [...card.querySelectorAll<HTMLElement>(".queue-steps span, [data-queue-step]")];
  /* A pack that renders both branches itself is honoured: toggle its result. */
  const preRendered = card.querySelector<HTMLElement>(".queue-result, [data-queue-result]");
  const preStamps = {
    approved: card.querySelector<HTMLElement>("[data-queue-stamp-approved]"),
    declined: card.querySelector<HTMLElement>("[data-queue-stamp-declined]"),
  };
  const preNotes = {
    approved: card.querySelector<HTMLElement>("[data-queue-note-approved]"),
    declined: card.querySelector<HTMLElement>("[data-queue-note-declined]"),
  };

  const buildResult = (state: Exclude<QueueState, "open">): HTMLElement => {
    const approved = state === "approved";
    const result = document.createElement("div");
    result.className = "queue-result";
    result.setAttribute("aria-live", "polite");

    const stamp = document.createElement("span");
    stamp.className = `queue-stamp is-${state}`;
    stamp.innerHTML = iconSvg(approved ? ICON.approve : ICON.cross);
    stamp.append(document.createTextNode((approved ? copy.approved : copy.declined) ?? ""));
    result.append(stamp);

    const note = document.createElement("p");
    note.textContent = (approved ? copy.approvedNote : copy.declinedNote) ?? "";
    result.append(note);

    const replay = document.createElement("button");
    replay.type = "button";
    replay.className = "queue-replay";
    replay.textContent = copy.replay ?? "";
    replay.addEventListener("click", () => setState("open"));
    result.append(replay);

    return result;
  };

  const setState = (state: QueueState) => {
    card.dataset.state = state;
    const open = state === "open";

    /* Remove any island-built result and restore the actions. */
    card.querySelectorAll(":scope > .queue-result").forEach((node) => {
      if (node !== preRendered) node.remove();
    });
    show(actions, open);

    if (preRendered) {
      show(preRendered, !open);
      show(preStamps.approved, state === "approved");
      show(preStamps.declined, state === "declined");
      show(preNotes.approved, state === "approved");
      show(preNotes.declined, state === "declined");
    } else if (!open) {
      const result = buildResult(state);
      if (actions) actions.insertAdjacentElement("afterend", result);
      else card.append(result);
    }

    /* pipeline: step 0 is always done; step 1 is done once a decision is made;
       step 2 goes live only when the change was approved. */
    steps[1]?.classList.toggle("is-done", !open);
    steps[2]?.classList.toggle("is-live", state === "approved");
  };

  approve?.addEventListener("click", () => setState("approved"));
  decline?.addEventListener("click", () => setState("declined"));
  card.querySelector<HTMLElement>(".queue-replay, [data-queue-replay]")?.addEventListener("click", () => setState("open"));

  setState((card.dataset.state as QueueState) || "open");
}
