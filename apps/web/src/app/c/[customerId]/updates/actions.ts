"use server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { marketPage } from "./market-page";

export async function olderResearch(customerId: string, cursor: string) {
  await requireAccess(customerId);
  if (typeof cursor !== "string" || !cursor || cursor.length > 512) throw new Error("Invalid research page");
  return marketPage(await db(), customerId, cursor);
}
