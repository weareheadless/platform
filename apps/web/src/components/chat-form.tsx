"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

function Send({ disabled }: { disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn btn-small chat-send" type="submit" disabled={pending || disabled}>
      {pending ? "Working…" : "Send"}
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
        placeholder={disabled ? "I'm working on your site…" : "Ask for any change. For example: use warmer colours, or add a page with our prices."}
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
