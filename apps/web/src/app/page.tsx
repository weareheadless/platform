import { redirect } from "next/navigation";

import { readSession } from "@/lib/auth";

export default async function Home() {
  const session = await readSession();
  if (!session) redirect("/sign-in");
  if (session.role === "operator") redirect("/c/all/overview");
  // A customer's home is their website; without a business yet, they name it first.
  redirect(session.customerId ? `/c/${session.customerId}/opportunities` : "/start");
}
