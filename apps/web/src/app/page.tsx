import { redirect } from "next/navigation";

import { clerkSessionArriving, homeFor, readSession } from "@/lib/auth";

export default async function Home() {
  const session = await readSession();
  if (session) redirect(homeFor(session));
  // /start absorbs every state a brand-new user can be in, including "Clerk's cookie is here but
  // the session is not readable yet"; /sign-in would have to bounce a signed-in browser back.
  redirect((await clerkSessionArriving()) ? "/start" : "/sign-in");
}
