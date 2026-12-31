"use client";

import { useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { MarketingReturnInputs } from "../marketing-return-context";

function SaveButton({ busy }: { busy: boolean }) {
  const { pending } = useFormStatus();
  const working = busy || pending;
  return (
    <button className="ops-primary" type="submit" disabled={working} aria-busy={working}>
      {working ? "Saving…" : "Save weekly draft"}
    </button>
  );
}

/**
 * The save step for a weekly draft. A second click while the server action is in flight is
 * ignored at the form and the button stays disabled until it settles, so a double click cannot
 * record two schedules. The action also refuses a duplicate fingerprint on the server.
 */
export function WeeklyDraftSaveForm({
  action,
  day,
  time,
  timezone,
  locales,
  instruction,
  submissionId,
  returnValues,
}: {
  action: (formData: FormData) => Promise<void>;
  day: string;
  time: string;
  timezone: string;
  locales: string;
  instruction: string;
  submissionId: string;
  returnValues: string[];
}) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);

  async function submit(formData: FormData): Promise<void> {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await action(formData);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      action={submit}
      onSubmit={(event) => {
        if (locked.current) event.preventDefault();
      }}
    >
      <MarketingReturnInputs values={returnValues} />
      <input type="hidden" name="submissionId" value={submissionId} />
      <input type="hidden" name="day" value={day} />
      <input type="hidden" name="time" value={time} />
      <input type="hidden" name="timezone" value={timezone} />
      <input type="hidden" name="locales" value={locales} />
      <input type="hidden" name="instruction" value={instruction} />
      <SaveButton busy={busy} />
    </form>
  );
}
