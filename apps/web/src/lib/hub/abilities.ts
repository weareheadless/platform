/**
 * Abilities: the named, versioned side effects the hub can run for an event.
 *
 * An ability is data, not code. A rule builds it from the stored submission, and a connector
 * implements it. Version 1 of `mail.deliver` is the only ability today; a later version is a
 * new shape beside it, never a change to this one; version 2 adds attachments.
 */

/** `mail.deliver v1`: send one plain-text email through a mail connector. */
export type MailDeliverV1 = {
  ability: "mail.deliver";
  version: 1;
  to: string[];
  subject: string;
  text: string;
  replyTo?: string;
  fromName: string;
};

export type MailAttachment = { filename: string; type: string; content: string };

export type MailDeliverV2 = Omit<MailDeliverV1, "version"> & { version: 2; attachments: MailAttachment[] };

export type Ability = MailDeliverV1 | MailDeliverV2;

/** The key a run is recorded under. A new ability version is a new key. */
export function abilityKey(ability: Ability): string {
  return ability.ability;
}

/** What every mail connector accepts, whatever provider implements the ability. */
export type MailMessage = {
  to: string[];
  subject: string;
  text: string;
  replyTo?: string;
  fromName: string;
  attachments?: MailAttachment[];
};

/** A connector implements one ability. Google or Microsoft mail later implement this same one. */
export interface MailConnector {
  deliver(message: MailMessage): Promise<{ messageId: string }>;
}
