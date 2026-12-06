"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Starts the first build once, as soon as the site is ready, then shows the result.
 *
 * The build runs 90-150 s, so it is a request of its own (`POST /api/site/first-build`), never a
 * Server Action: Next serializes Server Actions per client, and an action held open that long
 * blocks every other button on the page until it finishes.
 */
export function AutoStart({ customerId, siteId }: { customerId: string; siteId: string }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void fetch("/api/site/first-build", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerId, siteId }),
    })
      .catch(() => undefined)
      .then(() => router.refresh());
  }, [customerId, siteId, router]);
  return null;
}
