"use client";

import { useEffect, useRef } from "react";

/** Keeps its scrolling parent at the newest message. */
export function ScrollEnd({ count }: { count: number }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    ref.current?.parentElement?.scrollTo({ top: 1e9 });
  }, [count]);
  return <li ref={ref} aria-hidden="true" style={{ listStyle: "none" }} />;
}
