"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { HANDOFF_MAX } from "@/lib/ask-handoff";
import { EditorHandoffContext, type EditorHandoff } from "./workspace-surfaces";

function Send({ disabled }: { disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button className="send" type="submit" disabled={pending || disabled} aria-label="Send">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 19V5 M6 11l6-6 6 6" />
      </svg>
    </button>
  );
}

/** Enter sends, Shift+Enter makes a new line: a chat, not a form. */
export function ChatForm({
  action,
  disabled,
  placeholder = "Ask for any change…",
  initialDraft = "",
  onDraftChange,
}: {
  action: (formData: FormData) => Promise<void>;
  disabled?: boolean;
  placeholder?: string;
  /** A question another surface has already written; the owner sends it, or edits it. */
  initialDraft?: string;
  /** Told of every change to the unsent words, so another responder can take them over. */
  onDraftChange?: (draft: string) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [draft, setDraft] = useState(initialDraft);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const handoff = useContext(EditorHandoffContext);
  const [appliedHandoff, setAppliedHandoff] = useState<EditorHandoff | null>(null);
  // The owner's own draft wins; a handoff only fills an empty composer, and stays editable/unsent.
  if (handoff && appliedHandoff !== handoff) {
    setAppliedHandoff(handoff);
    setDraft((current) => (current.trim() ? current : handoff.instruction));
  }
  useEffect(() => {
    if (handoff && appliedHandoff === handoff) handoff.consume();
  }, [handoff, appliedHandoff]);
  useEffect(() => {
    onDraftChange?.(draft);
  }, [draft, onDraftChange]);
  // Ready to type on a computer; on a phone the keyboard would cover the site.
  useEffect(() => {
    if (!disabled && window.matchMedia("(min-width: 861px)").matches) form.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [disabled]);
  return (
    <form
      ref={form}
      className="chat-form"
      onSubmit={(event) => {
        if (submitting.current) {
          event.preventDefault();
          return;
        }
        submitting.current = true;
        setPending(true);
      }}
      action={async (formData) => {
        if (!submitting.current) {
          submitting.current = true;
          setPending(true);
        }
        setFailure(null);
        const sentDraft = String(formData.get("message") ?? "");
        try {
          await action(formData);
          setDraft((current) => current === sentDraft ? "" : current);
        } catch {
          // Keep the controlled value intact so a failed turn can be retried verbatim.
          setFailure("The request wasn’t sent. Your message is still here; try again.");
        } finally {
          submitting.current = false;
          setPending(false);
        }
      }}
    >
      <textarea
        name="message"
        className="chat-input"
        rows={2}
        required
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (failure) setFailure(null);
        }}
        aria-label="Message"
        aria-describedby="chat-form-hint"
        disabled={disabled || pending}
        placeholder={disabled ? "Working on your site…" : placeholder}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            form.current?.requestSubmit();
          }
        }}
      />
      {onDraftChange && draft.trim().length > HANDOFF_MAX ? (
        <span role="alert">Shorten to {HANDOFF_MAX} characters to send.</span>
      ) : null}
      <Send disabled={disabled || pending || Boolean(onDraftChange && draft.trim().length > HANDOFF_MAX)} />
      <span id="chat-form-hint" className="chat-form-hint">Enter to send · Shift+Enter for a new line</span>
      {failure ? <span className="chat-form-error" role="alert">{failure}</span> : null}
    </form>
  );
}
