"use client";

/**
 * Hand one item on a screen to the assistant, with the question already written.
 *
 * The dashboard is a set of doors, and this is the one that leads into research: the item's own
 * words are put in the composer, so the owner continues the thought instead of describing it
 * again. The assistant dock listens for the event, which is why this works on any surface.
 */
export function AskAbout({ question, label = "Ask about this" }: { question: string; label?: string }) {
  return (
    <button
      type="button"
      className="ask-about"
      onClick={() => window.dispatchEvent(new CustomEvent("assistant:open", { detail: { ask: question } }))}
    >
      {label}
      <span className="ask-about-arrow" aria-hidden="true">↗</span>
    </button>
  );
}
