"use client";

import { useFormStatus } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

type Values = Record<string, string>;

function sortedValues(values: Values): Values {
  return Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
}

function fromForm(form: HTMLFormElement): Values {
  return sortedValues(Object.fromEntries(
    Array.from(new FormData(form).entries())
      .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  ));
}

function fromData(data: FormData): Values {
  return sortedValues(Object.fromEntries(
    Array.from(data.entries()).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  ));
}

function preserveOnReactReset(form: HTMLFormElement | null, values: Values): void {
  if (!form) return;
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements.namedItem(name);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      // React resets uncontrolled inputs after an action resolves. Move their reset value first.
      field.defaultValue = value;
    } else if (field instanceof RadioNodeList) {
      for (const item of Array.from(field)) {
        if (item instanceof HTMLInputElement) item.defaultValue = value;
      }
    }
  }
}

function sameValues(left: Values, right: Values): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn btn-primary" type="submit" disabled={pending} aria-busy={pending}>
      {pending ? "Saving…" : "Save profile"}
    </button>
  );
}

/**
 * Client-side form state around the existing server action. The submitted snapshot becomes the
 * new baseline only after success; edits made while that request is in flight stay dirty.
 */
export function ProfileForm({
  action,
  initialValues,
  syncMessage,
  children,
}: {
  action: (data: FormData) => Promise<void>;
  initialValues: Values;
  syncMessage: string;
  children: ReactNode;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const initial = useMemo(() => sortedValues(initialValues), [initialValues]);
  const [baseline, setBaseline] = useState(initial);
  const [current, setCurrent] = useState(initial);
  const [saveMessage, setSaveMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  const dirty = !sameValues(current, baseline);

  const updateCurrent = useCallback(() => {
    if (formRef.current) setCurrent(fromForm(formRef.current));
  }, []);

  const submit = useCallback(async (data: FormData) => {
    const submitted = fromData(data);
    setSaveError("");
    setSaveMessage("");
    try {
      await action(data);
    } catch {
      // Do not throw through React's form action: the values remain mounted for retry.
      const live = formRef.current ? fromForm(formRef.current) : submitted;
      preserveOnReactReset(formRef.current, live);
      setCurrent(live);
      setSaveError("Could not save this profile. Your edits are still here; try again.");
      return;
    }
    // React resets uncontrolled fields after a successful form action. Restore their live
    // values after that reset, including edits made while the request was in flight.
    const live = formRef.current ? fromForm(formRef.current) : submitted;
    preserveOnReactReset(formRef.current, live);
    setBaseline(submitted);
    setCurrent(live);
    setSaveMessage(sameValues(live, submitted)
      ? "Profile saved here."
      : "Submitted profile saved here. Newer edits are still unsaved.");
  }, [action]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const guardNavigation = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || link.hasAttribute("download")) return;
      const destination = new URL(link.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.href === window.location.href) return;
      if (!window.confirm("You have unsaved profile changes. Leave this page and discard them?")) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("click", guardNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", guardNavigation, true);
    };
  }, [dirty]);

  return (
    <form
      ref={formRef}
      action={submit}
      onChange={updateCurrent}
      onReset={(event) => event.preventDefault()}
      className="about-form settings-profile"
    >
      {children}
      <div className="about-actions">
        <SaveButton />
        {dirty ? <span className="profile-dirty" role="status">Unsaved changes</span> : null}
        {saveMessage ? <span className="profile-saved" role="status">{saveMessage}</span> : null}
        <span className="profile-sync" role="status">{syncMessage}</span>
        {saveError ? <span className="profile-save-error" role="alert">{saveError}</span> : null}
      </div>
    </form>
  );
}

// Keep the submit button inside the form-status context; separately exported for focused tests.
export { SaveButton as ProfileSaveButton };
