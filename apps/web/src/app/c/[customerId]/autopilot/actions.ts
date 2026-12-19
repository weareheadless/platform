"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { runLocked } from "@/lib/autopilot-lane";

/**
 * The button: run the lane for this account now, the same lane the timer calls.
 *
 * It is the same code path on purpose — a button that decided differently would make the
 * schedule and the button two products. The run may take minutes (a webmaster turn plus the
 * second look), so the form disables itself while it waits.
 */
export async function runAutopilotAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const outcome = await runLocked(customerId, undefined, false);
  revalidatePath(`/c/${customerId}/autopilot`);
  revalidatePath(`/c/${customerId}/opportunities`);
  redirect(`/c/${customerId}/autopilot?ran=${outcome.state}`);
}
