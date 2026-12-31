"use client";

import { ASSISTANT_OPEN } from "@/lib/ask-handoff";
import { SPECIALIST_OPEN, type Topic } from "@/lib/specialist";

export function SpecialistButton({ className, children, ...topic }: Omit<Topic, "role"> & {
  role: Topic["role"] | "website"; className?: string; children: React.ReactNode;
}) {
  return <button className={className} type="button" aria-haspopup="dialog" onClick={() => {
    window.dispatchEvent(new CustomEvent(topic.role === "website" ? ASSISTANT_OPEN : SPECIALIST_OPEN, { detail: topic }));
  }}>{children}</button>;
}
