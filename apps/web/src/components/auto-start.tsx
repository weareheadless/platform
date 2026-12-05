"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/** Starts the first build once, as soon as the site is ready, then shows the result. */
export function AutoStart({ action }: { action: () => Promise<void> }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void action().then(() => router.refresh());
  }, [action, router]);
  return null;
}
