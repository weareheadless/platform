"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearEditorHandoff, writeEditorHandoff } from "./workspace-surfaces";

/**
 * Hand a research finding's instruction to the website editor's chat. The instruction is stored
 * once for this customer and site, then the editor opens the floating chat with it in the
 * composer, unsent so the owner can edit it before sending.
 */
export function ResearchEdit({
  customerId,
  siteId,
  instruction,
}: {
  customerId: string;
  siteId: string;
  instruction: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function updateWebsite() {
    if (busy) return;
    setFailure(null);
    if (!writeEditorHandoff(customerId, siteId, instruction)) {
      setFailure("Couldn’t carry that instruction to the website editor. Try again.");
      return;
    }
    setBusy(true);
    try {
      await router.push(`/c/${encodeURIComponent(customerId)}/site/${encodeURIComponent(siteId)}/edit`);
    } catch {
      clearEditorHandoff(customerId, siteId);
      setFailure("Couldn’t open the website editor. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => void updateWebsite()} disabled={busy}>
        Update website
      </button>
      {failure ? <span role="alert">{failure}</span> : null}
    </>
  );
}
