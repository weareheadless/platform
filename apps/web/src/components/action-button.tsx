"use client";

import { useFormStatus } from "react-dom";

function Inner({ label, busy, variant }: { label: string; busy: string; variant?: "primary" | "quiet" }) {
  const { pending } = useFormStatus();
  return (
    <button className={variant === "quiet" ? "btn-quiet" : "btn btn-small"} type="submit" disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** A one-button form that disables itself while its server action runs. */
export function ActionButton({ action, label, busy, variant }: { action: () => Promise<void>; label: string; busy: string; variant?: "primary" | "quiet" }) {
  return (
    <form action={action} className="inline-form">
      <Inner label={label} busy={busy} variant={variant} />
    </form>
  );
}
