/**
 * The rules: what the hub does for an event.
 *
 * A rule names the event it answers, the ability it runs, and how it builds that ability from
 * the stored submission. For v1 every site has the same built-in rule: a form submission is
 * delivered by email to the account owner.
 */
import type { Ability, MailDeliverV1 } from "./abilities";

/** A stored form submission, as the hub read it back from the site. */
export type Submission = {
  id: string;
  form: string;
  page: string;
  name: string;
  email: string;
  message: string;
  /** Extra fields the form carried, as the site stored them. */
  fields: Record<string, string>;
};

export type RuleContext = {
  siteId: string;
  /** The site's title, shown as the display name and in the subject. */
  siteTitle: string;
  submission: Submission;
  recipients: string[];
  language: "en" | "es";
};

export type Rule = {
  eventType: string;
  ability: string;
  recipients(submission: Submission, owners: string[]): { to: string[] } | { skip: string };
  build(context: RuleContext): Ability;
};

/** The plain-text message a visitor's submission becomes. */
function mailDeliver(context: RuleContext): MailDeliverV1 {
  const { submission, siteTitle, recipients } = context;
  const name = submission.name.trim();
  const email = submission.email.trim();
  const who = name || email || "a visitor";
  const lines = [`Name: ${name || "—"}`, `Email: ${email || "—"}`, `Page: ${submission.page || "/"}`, "", "Message:", submission.message.trim() || "—"];
  const other = Object.entries(submission.fields);
  if (other.length) {
    lines.push("", "Other fields:");
    for (const [key, value] of other) lines.push(`  ${key}: ${value}`);
  }
  lines.push("", `Reply to this email to answer ${who}.`);
  return {
    ability: "mail.deliver",
    version: 1,
    to: recipients,
    subject: `New message from ${who} — ${siteTitle}`,
    text: lines.join("\n"),
    replyTo: email || undefined,
    fromName: `${siteTitle} via weareheadless`,
  };
}

function ownerRecipients(_submission: Submission, owners: string[]) {
  return { to: owners };
}

export function ackRecipients(submission: Submission, owners: string[]): { to: string[] } | { skip: string } {
  const email = submission.email.trim();
  if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(email)) return { skip: "invalid email" };
  if (owners.some((owner) => owner.trim().toLowerCase() === email.toLowerCase())) return { skip: "owner address" };
  return { to: [email] };
}

function visitorAck(context: RuleContext): MailDeliverV1 {
  const { siteTitle, recipients } = context;
  const spanish = context.language === "es";
  return {
    ability: "mail.deliver",
    version: 1,
    to: recipients,
    subject: spanish ? `Recibimos tu mensaje — ${siteTitle}` : `We received your message — ${siteTitle}`,
    text: spanish
      ? `Hola:\n\nGracias por escribir a ${siteTitle}. Tu mensaje llegó y te responderemos a esta dirección.\n\nEste es un aviso automático; no hace falta que lo respondas.\n\n— ${siteTitle}`
      : `Hello,\n\nThank you for writing to ${siteTitle}. Your message arrived, and we will answer you at this address.\n\nThis is an automatic confirmation, so there is no need to reply to it.\n\n— ${siteTitle}`,
    fromName: `${siteTitle} via weareheadless`,
  };
}

/** The built-in rules. Version 1 is the same for every site. */
export const BUILT_IN_RULES: Rule[] = [
  { eventType: "form.submitted", ability: "mail.deliver", recipients: ownerRecipients, build: mailDeliver },
  { eventType: "form.submitted", ability: "mail.deliver:ack", recipients: ackRecipients, build: visitorAck },
];

export function rulesFor(eventType: string): Rule[] {
  return BUILT_IN_RULES.filter((rule) => rule.eventType === eventType);
}

export function ruleFor(eventType: string, ability: string): Rule | null {
  return BUILT_IN_RULES.find((rule) => rule.eventType === eventType && rule.ability === ability) ?? null;
}
