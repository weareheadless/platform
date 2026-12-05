"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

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
export function ChatForm({ action, disabled }: { action: (formData: FormData) => Promise<void>; disabled?: boolean }) {
  const form = useRef<HTMLFormElement>(null);
  // Ready to type on a computer; on a phone the keyboard would cover the site.
  useEffect(() => {
    if (!disabled && window.matchMedia("(min-width: 861px)").matches) form.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [disabled]);
  return (
    <form
      ref={form}
      className="chat-form"
      action={async (formData) => {
        form.current?.reset();
        await action(formData);
      }}
    >
      <textarea
        name="message"
        className="chat-input"
        rows={2}
        required
        disabled={disabled}
        placeholder={disabled ? "Working on your site…" : "Ask for any change…"}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            form.current?.requestSubmit();
          }
        }}
      />
      <Send disabled={disabled} />
    </form>
  );
}
