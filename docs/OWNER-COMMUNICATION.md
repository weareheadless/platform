# Owner communication

Open a workspace to choose who answers. The selected website stays in the top bar.
Opening a conversation, reviewing a handoff or editing a request sends nothing.

| Workspace | Who answers | What the owner can do |
| --- | --- | --- |
| Today | Executive assistant | Discuss priorities. Open a Marketing question directly with the director. |
| Website | Website agent | Ask about the site and prepare changes alongside the preview. Review content in the CMS and code on its change page. |
| Marketing | Marketing director | Discuss the eight specialists' investigations, answer a question, defer it or ask for a recommendation. |
| Analytics | Data analyst | Compare the selected website's reporting windows and ask what the evidence supports. |
| Leads | Sales assistant | Discuss follow-up privately. The visitor inbox is separate. The assistant cannot read private visitor messages or contact a visitor. |
| Settings | Platform support | Get guidance. A conversation cannot change permissions or settings. |

## What the team knows

The workspace determines the instructions and available evidence. The director can use
the current CrawlSEO review, including its findings, questions and reasoning. It can
recommend how an owner answer affects the proposals that depend on it. The assessment
stays read-only. A reply does not accept a plan, update a fact, start a job or publish a change.

The specialists share relevant business profile data and confirmed knowledge, restricted
to the business and selected site. Analytics checks the external mapping, native site
and project IDs and dates for the selected window and comparison. Missing coverage,
notification records and search traffic cannot establish qualified leads or revenue.

Specialist threads are separate by business, website, person and role. Website uses its
existing site thread (`chat_messages`). Marketing also records owner messages and
director replies in the business conversation (`marketing_messages`), visible to
members with access to the business. Confirmation of knowledge is a separate command.
An ordinary note on that page stays a note. Use **Talk to Marketing** for a reply.

If the conversation fails to load, **Retry** reads it again and keeps your draft.
It sends nothing. **Retry reply** asks for another attempt at a saved message
that received no reply. When the website or owner changes, reload the workspace.

In Marketing Briefing, **Hide** removes an optional finding summary from this
browser for the signed-in person and selected website. Its evidence link stays
available. Choose **Undo** immediately, or **Show hidden** and **Restore** later.
A new investigation or changed finding or evidence makes the summary visible again.
Questions, decisions, failures and status remain visible.

## A question from research

Today and Marketing show the same question and the proposals that depend on it.
An assessment question can appear before the team has sent any message. A sent
question links to its record in the conversation. Only the current designated
marketing owner can send a Marketing message or confirm knowledge. An administrator
can manage the designation in Settings.

1. Choose **Answer**, **Discuss** or **Defer**. Review the wording before sending.
2. The server checks the investigation cycle, plan, fact, question and related proposal
   revisions. A replaced assessment can invalidate a question even if the plan revision
   stayed the same. Each send also checks the exact previous message and follow-up.
   If another tab has already answered, the draft stays editable. Reopen the
   current question before replying.
3. The recorded answer or deferral remains visible through later discussion. Waiting,
   reviewing, failed and replied describe the latest attempt to obtain a director reply.
   A follow-up appears on Today, in Marketing, in the conversation and on the
   affected proposals. Opening the conversation creates no messages. During a
   discussion the follow-up pauses; it reappears if the discussion fails. If you
   only discussed the question and there is no follow-up, the unanswered original
   returns when the director replies or the attempt fails. An answer
    or deferral closes that follow-up immediately.
4. If the attempt fails or expires, reopen the conversation. Retry the latest failed
   turn without creating a second owner note. A changed question or designation requires
    reviewing the current state first.

**Defer** keeps the question open. Today and Marketing show the return time in
UTC and let you return early. On the first visit at least 24 hours after the
deferral, the same unresolved question returns to the owner count and the
conversation. Discussion keeps the original time. A pending review pauses the
reminder, and an active follow-up takes priority. Answering clears the reminder;
deferring again sets a new time. A new owner designation can review the question
immediately. The dashboard checks this on each read. It sends no notifications.
Once the team question closes in the conversation, its reminder disappears
even if the assessment still lists it. An open tab cannot answer it again.

After **Answer**, the director gives unapproved advice for each proposal revision
linked to that question. The reply, follow-up and advice are saved together.
Missing, repeated or unrelated proposal references cause the reply to fail.
Discussion can clarify the question without revising advice. A deferral cannot
ask for another answer. The original assessment and confirmed knowledge stay
unchanged. Older plain replies remain visible without inferred advice.

## Explicit handoffs

- **Analytics, Today or Leads → Marketing.** Choose **Review with Marketing** on a
  completed reply. Review the reply, add a message and choose **Share and send to
  Marketing**. The server checks the source role, author, business, website and completed
  reply. The destination keeps the source reference. Other turns stay in the original thread.
- **Marketing → Website.** Choose **Review a Website draft request** on a director
  reply. The draft includes the reply and any proposal advice. Edit the request
  and press Send. The Website message stores the source turn
  and the edited words. A retry must match the original request and designation.
  The conversation reports a queued request only after queue acknowledgement.
  Delivery to the queue proves neither preparation nor publication.
- **Finding or proposal → Website.** A finding can also seed an editable Website request.
  This shortcut carries the wording without a director turn. It uses ordinary Website
  permissions. Neither handoff bypasses CMS publication or code approval.

## Scope and delivery

`assistant-dock.tsx` resolves the website in the path or query. A single ready site
can be selected automatically. Multiple ready sites require a choice. Foreign,
missing and unready selections cannot send. A change of business or website clears
the panel and late responses are discarded. Private text stays out of URLs.

`specialist-actions.ts` checks access and the server-confirmed website. Messages must
fit in 4,000 characters. Migration 0094 stores the turn and commits its Marketing
note atomically. `wh-site-jobs` receives only identifiers. The consumer claims one
attempt, loads scoped evidence and asks the OpenAI model through the AI Gateway.
It rechecks marketing authority, question and website before saving a reply. The
director reply and completed turn commit together. A superseded attempt cannot write
after expiry or retry. Queue and provider failures leave the owner message intact.

## Acceptance

Check `specialist-turns`, `specialist-dispatch`, `website-specialist-handoff`,
`scoped-analytics`, `marketing-owner-questions-ui`, `assistant-dock-scope` and
`marketing-conversation` in `apps/web/tests`. Fixtures exercise failure and replay.
For live acceptance, verify a designated owner's question and follow-up, site
switching, revocation and the two reviewed transfers on phone and desktop. Check
publication and measured outcomes separately when authorised evidence exists.
See [open checks](AUDIT-2026-12.md) for the current limits.
