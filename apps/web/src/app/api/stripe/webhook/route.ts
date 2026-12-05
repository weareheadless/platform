/**
 * Stripe events that change what a customer may do: a subscription created, changed or ended.
 * The signature is checked before anything is read.
 */
import { applySubscription, stripe, verifyWebhook } from "@/lib/billing";
import { db } from "@/lib/db";

type Event = { type: string; data: { object: Record<string, unknown> } };

export async function POST(request: Request): Promise<Response> {
  const payload = await request.text();
  if (!(await verifyWebhook(payload, request.headers.get("stripe-signature")))) {
    return new Response("bad signature", { status: 400 });
  }
  const event = JSON.parse(payload) as Event;
  const database = await db();
  try {
    if (event.type.startsWith("customer.subscription.")) {
      await applySubscription(database, event.data.object as never);
    } else if (event.type === "checkout.session.completed") {
      const subscriptionId = event.data.object.subscription;
      if (typeof subscriptionId === "string") await applySubscription(database, await stripe("GET", `/subscriptions/${subscriptionId}`));
    }
  } catch (error) {
    console.error("[billing] webhook", event.type, error);
    return new Response("failed", { status: 500 });
  }
  return new Response("ok");
}
