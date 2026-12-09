"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { startFirstBuildAction } from "@/app/c/[customerId]/opportunities/site-actions";

/**
 * Starts the first build once, as soon as the site is ready, then shows the result.
 *
 * The action enqueues it and returns at once: the build takes half a minute to a few minutes, and
 * a request from a page is cut at about thirty seconds (measured — a half-built site and a chat
 * waiting on an answer nobody would write). The queue runs it; the page polls while it works.
 */
export function AutoStart({ customerId, siteId }: { customerId: string; siteId: string }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void startFirstBuildAction(customerId, siteId)
      .catch(() => undefined)
      .then(() => router.refresh());
  }, [customerId, siteId, router]);
  return null;
}
