"use client";

import { useRef } from "react";
import { useFormStatus } from "react-dom";

function Send() {
  const { pending } = useFormStatus();
  return (
    <>
      {pending ? <p className="chat-working">Working on it… this can take up to a minute.</p> : null}
      <button className="btn btn-small" type="submit" disabled={pending}>
        {pending ? "Working…" : "Send"}
      </button>
    </>
  );
}

export function ChatForm({ action }: { action: (formData: FormData) => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={form}
      className="chat-form"
      action={async (formData) => {
        await action(formData);
        form.current?.reset();
      }}
    >
      <textarea
        name="message"
        className="chat-input"
        rows={3}
        required
        placeholder="Tell me what to change. For example: make the headline about fresh bread every morning, and use warm colours."
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) form.current?.requestSubmit();
        }}
      />
      <Send />
    </form>
  );
}
