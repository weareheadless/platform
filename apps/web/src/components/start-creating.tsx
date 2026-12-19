"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { startSiteCreationAction } from "@/app/c/[customerId]/opportunities/site-actions";

/**
 * Starts the site's creation once, on the page that shows it being made.
 *
 * The action enqueues it and returns at once; the queue makes the site (a database, a bucket, a
 * Worker, its first request, setup, sign-in, the design), which takes longer than a page's request
 * survives (measured: cut at ~30 s, mid-creation). The page polls the row and shows each step; the
 * row's step is the claim, so a reload or a second tab cannot make it twice.
 */
export function StartCreating({ customerId, siteId }: { customerId: string; siteId: string }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void startSiteCreationAction(customerId, siteId)
      .catch(() => undefined)
      .then(() => router.refresh());
  }, [customerId, siteId, router]);
  return null;
}
