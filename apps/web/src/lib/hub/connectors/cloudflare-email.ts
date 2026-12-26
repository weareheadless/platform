/**
 * Cloudflare Email Service connector for `mail.deliver v1`.
 *
 * The hub runs as a Worker, so it sends through the `send_email` binding (`env.EMAIL`) rather
 * than a token: the sender is a mailbox on our own domain (weareheadless.com), which is
 * onboarded to Email Service, and the binding may send to any address on a Workers Paid plan.
 * The account is on a paid plan (it runs Workers for Platforms), so arbitrary recipients work.
 *
 * Add this to apps/web/wrangler.jsonc (the owner of the file adds it; this code does not):
 *
 *   "send_email": [{ "name": "EMAIL" }]
 *
 * The binding's `send()` returns `{ messageId }`; delivery status is in the Email Service
 * Activity log. The REST alternative, if the binding is ever unavailable, is
 * `POST /accounts/{account_id}/email/sending/send` with a token that has Email Sending Write
 * (a `CLOUDFLARE_EMAIL_API_TOKEN` secret) — the same plan and sender-domain rules apply.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";

import type { MailConnector, MailMessage } from "../abilities";

/** The sender mailbox, on our own domain. Override with the `MAIL_FROM_ADDRESS` var. */
export const DEFAULT_FROM_ADDRESS = "forms@weareheadless.com";

type EmailAddress = { email: string; name?: string };

/** The subset of the Cloudflare `send_email` binding the hub uses. */
export type SendEmailBinding = {
  send(message: {
    to: string[];
    from: EmailAddress;
    subject: string;
    text: string;
    replyTo?: EmailAddress | string;
    attachments?: { content: string; filename: string; type: string; disposition: "attachment" }[];
  }): Promise<{ messageId: string }>;
};

async function sendBinding(): Promise<{ binding: SendEmailBinding; from: string }> {
  const { env } = await getCloudflareContext({ async: true });
  const config = env as { EMAIL?: SendEmailBinding; MAIL_FROM_ADDRESS?: string };
  if (!config.EMAIL) throw new Error("the EMAIL send_email binding is not configured on the Worker");
  return { binding: config.EMAIL, from: config.MAIL_FROM_ADDRESS ?? DEFAULT_FROM_ADDRESS };
}

export async function deliverMail(message: MailMessage): Promise<{ messageId: string }> {
  const { binding, from } = await sendBinding();
  const result = await binding.send({
    to: message.to,
    from: { email: from, name: message.fromName },
    subject: message.subject,
    text: message.text,
    // A bare address: the binding refuses an address object without a string name.
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    ...(message.attachments?.length ? { attachments: message.attachments.map((a) => ({ ...a, disposition: "attachment" as const })) } : {}),
  });
  return { messageId: result.messageId };
}

/** The mail connector the hub uses. */
export const cloudflareEmail: MailConnector = { deliver: deliverMail };
