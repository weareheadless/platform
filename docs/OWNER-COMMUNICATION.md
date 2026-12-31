# Owner communication

How an owner talks to the platform today, who answers, and what may change as a result. This
describes the code on `feat/ask-handoffs`. There is **no unified router**: each surface stores its
own messages, and nothing moves a message automatically. The only moves are the two explicit handoffs
below, each started and confirmed by the owner. The role line every entry point shows comes from
`apps/web/src/lib/conversation-roles.ts`; Ask's responder lines come from `lib/ask-handoff.ts`.

## One rule for the owner

| Where | Who acts | What it may do | What it never does |
| --- | --- | --- | --- |
| **Assistant** (the `Ask` dock on every screen; the chat beside the site on Website) | The site agent (webmaster), for one selected website | Answer questions, save business facts to the record, prepare website changes | Publish. Content comes back as drafts the owner publishes (Content or Wix); code comes back as a proposal the owner approves on its change page |
| **Marketing conversation** (`/c/<id>/marketing/conversation`, Today's "Marketing conversation" block) | The owner, writing to the marketing team | Keep the owner's messages, answers to team questions and confirmed knowledge | Change the website or start a job. Team replies are not connected |
| **Leads** (`/c/<id>/site/<site>/leads`) | Visitors of that site | Show their messages and whether the notification email went out | Reply to a visitor |
| **Intake** (`/c/<id>/site/new`) | Setup | Collect the business record before a site exists | Change a live site (there is none yet) |

The owner's entry point is **Ask**, for the website selected in the top bar. Ask asks one question
first, "Who should answer", with three choices (`RESPONDERS` in `lib/ask-handoff.ts`):

| Choice | What happens | Line shown |
| --- | --- | --- |
| **Website agent** (default) | The selected website's site-agent thread, as before | "Prepares changes to this website and answers questions about it. Nothing goes live until you publish or approve it." |
| **Marketing team** | Write or bring over the words, review them, then record them in the Marketing conversation for the confirmed website | "Records your message in the Marketing conversation for this website. Nothing replies automatically; team replies are not connected yet." |
| **Visitor messages** | A link to that website's Leads inbox | "Messages your website's visitors sent. Open them in Leads; nothing is sent from there." |

Switching never sends, stores, queues or navigates. The unsent words move with the owner, in
memory only. The website agent's footer still links to the whole Marketing conversation and to Leads.

## Handoffs

### Ask → Marketing: review before transfer
1. The owner has typed a question for the website agent and not sent it. They choose **Marketing
   team**, and the words are put into the Marketing box. Nothing has been sent.
2. **Review before recording** calls `reviewMarketingHandoffAction`
   (`app/c/[customerId]/ask-handoff-actions.ts`), which only reads. It checks `requireAccess`,
   resolves the website with `resolveAssistantSite` (this customer's own ready site, pinned to the
   one on screen), and checks `readMarketingOwner`. The panel then shows the exact words and the
   website's name, and says no reply will come.
   - A person without the designation sees "Only the business's designated marketing owner can
     record messages for the team. Nothing was recorded." and has no Record button.
3. **Record for the marketing team** calls `recordMarketingHandoffAction`. It resolves the website
   again and refuses `site_changed` if it is not the one reviewed. It refuses empty words and words
   over 4,000 characters (never cut), then writes through the Marketing conversation's own
   `postMarketingMessage`: owner-designation fence in D1, ready-site check, one retry id per
   reviewed message, so a second press records the message once.
4. On success the panel says: "Recorded in the Marketing conversation for <site>. No one has
   replied. Team replies are not connected yet, so nothing will answer here." It links to the
   conversation (`?siteId=<site>` only).
   - Every refusal line ends "Nothing was recorded."
5. **Ask the website agent instead** / **Back to the website agent** returns the words to the
   website agent's composer, unsent.

Nothing in this path writes `chat_messages`, queues a turn or writes a team message.

### Marketing finding → Ask: a reviewable website-change draft
- The Opportunities case (`ProposalCase`) and each specialist finding (`SpecialistReport`, in
  `components/marketing-priorities.tsx`) show **Ask the website agent for this change**
  (`components/ask-website-change.tsx`).
- The button dispatches `assistant:open` with `{ ask, siteId }`. `ask` is `websiteChangeDraft`: the
  finding's title, what the team observed, what it would do, and "Prepare the website change this
  needs as a draft for me to review. Don't publish anything."
- Ask switches to the website agent and puts the draft in the composer, marked "A draft from
  Marketing for <site>. Read and edit it; nothing is sent until you press Send."
- The draft is pinned: `draftFits` keeps it out of any other website's composer, and the panel
  says why.
- Available to anyone who can use Ask, like the assistant itself. Sending is an ordinary turn, so
  its result is a draft or proposal that waits for the owner.

### Private text never goes in a URL
Unsent words travel in component state and a window event. Links carry only `siteId`. The tests
check the dock and handoff sources for text query parameters and programmatic navigation.

## Which website the assistant is about

The selection follows the top bar's rule (`scopeOf` in `components/section-nav.tsx`): the website in
the path, else the screen's `?siteId=`, else `?marketingSite=`.

- **Client:** `components/assistant-dock.tsx` sends that id with every read, every 3-second poll and
  every turn. The panel is keyed by the selection, so a switch remounts it. Messages, a running turn,
  a seeded question and an error never carry over; only whether the panel is open does. A late
  reply for another selection is dropped (`viewFor`).
- **Server:** `app/c/[customerId]/assistant-actions.ts`
  - Both actions run `requireAccess`, then `resolveAssistantSite` (`lib/assistant-site.ts`).
  - A named website is honoured only when `readSiteForCustomer` finds it for this exact customer and
    its status is `ready`. Otherwise the reply is `unknown` (another business's website, a missing
    id, a malformed value) or `not_ready`. The assistant never substitutes a sibling.
  - With no selection, a business with one ready website gets that website (the single-site flow is
    unchanged). A business with several gets `choose`; zero gives `none`.
  - A refused ask **stores nothing and queues nothing**. The panel lists the business's ready
    websites as links to the same screen for that website and keeps the composer disabled.
- **Layout:** `app/c/[customerId]/layout.tsx` offers the dock when the business has any ready
  website (`readyAssistantSites`). It no longer requires the newest website to be ready.
- **Approvals are unchanged and were already scoped.** Proposal cards link to
  `/c/<customer>/preview/<proposal>`, and draft cards to `/c/<customer>/site/<site>/cms`, both built
  from the turn's own site (`lib/webmaster-loop.ts`). The presses (`preview/actions.ts`:
  `publishRevisionAction` and the stage action, `rollbackReleaseAction`) take the site explicitly
  and check it with `readSiteForCustomer`. This change grants no publishing authority.
- **Website tab:** `webmaster-chat.tsx` already uses the path's site through
  `sendMessageAction` → `requireSite`.

## How each surface works

### Assistant (site agent)
- Storage: `chat_messages`, one thread per website. `saveOwnerMessage` stores the owner's turn.
- Queue: `enqueueSiteJob({ kind: "chat-turn", siteId, author, messageId })` (`lib/site-jobs.ts`).
  The worker runs `runChatTurn` (`lib/webmaster-turn.ts`), and `pendingChatTurn` answers a message
  once.
  - With a site-agent workspace, a record step runs first. It may answer `record_only` (business
    facts saved to the record and synced by `lib/context-sync.ts`; no website change) or
    `media_lookup`.
- Status: `siteIsWorking` / `turnStillRunning` drive "Working on it…" with the elapsed time.
- Publication: the model has no publish, delete, schedule or schema tools (`lib/webmaster.ts`). Turn
  output is CMS drafts (hosted and Wix sites) or code proposals (`webmaster-loop.ts`, "Nothing is
  held for an approval press"). Undo of the last turn is `undoTurnAction`.

### Marketing conversation
- Storage: `marketing_messages` (`migrations/0090`), `author IN ('owner','team')`, for the whole
  business or one site. Confirmed knowledge is stored in `marketing_facts` / `marketing_fact_events`.
- Permissions: reading needs `requireAccess`. Writing needs `readMarketingOwner`, an explicit, current
  marketing-owner designation checked against Clerk; an organisation admin role is not enough.
- Team side: questions are team messages tied to a fact revision. No app code writes
  `author = 'team'` today, so team replies are not connected.

### Leads
- `site/[siteId]/leads/page.tsx` reads the site's stored messages and notification email records.
  It has no reply, forward or assistant action.

## Wording on each surface (verified against the code)

| Surface | Text |
| --- | --- |
| Dock subtitle | "About <website> · changes wait for you"; "Choose a website" when refused; "Working on it" during a turn |
| Dock, empty thread | "Prepares changes to your website and answers questions about it. Nothing goes live until you publish or approve it. Ask about…" |
| Dock, refused | `CHOOSE_LINES`: "You have more than one website. Choose the one this is about; nothing is sent until you do." and the unknown, not ready and none variants |
| Dock and Website chat, card labels | "Look at it" (proposal; approved on its page), "Approve" (pending), "Publish in Content" / "Draft · publish in Wix" (draft), "✓" (record) |
| Website chat | subtitle "Changes wait for you"; empty state "You'll see the change on the right before it goes live." |
| Marketing conversation | "Questions and notes for your marketing team. Nothing here changes your website. Messages and confirmed knowledge are saved here; team replies are not connected yet. To change the website, ask your assistant." Read-only: "Only the business's designated marketing owner can message the team or confirm knowledge." |
| Today's Marketing block | "Questions and notes for your marketing team. Nothing here changes your website." |
| Leads | "Messages from your website's visitors. Nothing here replies to them; answer them yourself." |

## Acceptance journeys
1. **One website.** Today → Ask. The panel says "About <site> · changes wait for you"; a request
   comes back as a draft or proposal card, and nothing goes live until the owner publishes or
   approves it.
2. **Two websites, B selected.** Select B in the top bar (or open Marketing with `?siteId=B`). Ask
   stores the message in B's thread and queues B's turn; A's thread is untouched.
3. **Two websites, none selected** (e.g. `/c/<id>/analytics`). The panel says to choose and lists A
   and B as links to the same screen. The composer is disabled and nothing is stored.
4. **Switch while open.** With A's thread open, switch to B. A's messages and working state vanish
   at once, and B's thread loads; a late reply for A is dropped.
5. **Foreign or stale id.** `?siteId=<another business's site>`, a deleted id or a failed website
   is refused with its reason and stores nothing.
6. **Tell the team instead.** Type a question for the website agent, choose Marketing team, review
   it, then record it. It appears in the Marketing conversation for that website, and the panel says
   no reply will come. A member without the designation sees the reason and records nothing; so
   does an owner whose designation was revoked after the review.
7. **A visitor wrote.** Visitor messages → "Open Leads for <site>". Nothing is sent, and the unsent
   words wait under Website agent.
8. **From a finding to a change.** On a Marketing idea or specialist finding, press "Ask the website
   agent for this change". Ask opens with the draft, unsent; the owner edits it and presses Send, or
   not.

Tests: `tests/chat-action.test.ts` (single site, sibling, no selection, foreign, stale),
`tests/assistant-dock-scope.test.tsx` (scope sent on read, poll and turn; stale view dropped; remount
on switch; choice links), `tests/conversation-roles.test.tsx`, and `tests/ask-handoff.test.tsx`:
- review reads only; recording is exact and once, for the confirmed site, and never touches the
  site thread or queue;
- non-owner and post-review revocation;
- foreign, not-ready, ambiguous and changed site;
- empty and over-long words;
- another business's member;
- honest copy;
- the draft wording and its pin;
- the finding button has no link, form or text;
- switching never calls an action;
- unsent words never go in a URL.

## Findings and tradeoffs
- **All six destinations preserve a selected website.** Analytics and Settings carry `?siteId=`
  for Ask. Direct visits without a site still require a choice when several websites are ready.
  Each send names the website returned by the server, even for a single ready website.
- **The record is business-wide, the thread is per website.** "Tell me about your business"
  on a multi-site business also asks which website's thread to use first.
- **Client switch-clearing is checked by source structure (keyed remount) and a pure guard, not
  by a DOM test**: the web package has no DOM test environment.
- **Team replies are not wired**, and there is no cross-surface status ("the team saw it"). A
  recorded handoff is an ordinary owner message; nothing notifies anyone, and Ask does not show
  later team activity.
- **The handoff does not link the two threads.** The Marketing message does not reference the
  website-agent thread, and a draft sent from a finding does not reference the finding. Both would
  need a stored reference.
- **Handoff UI is tested at the server and in its source, not in a browser.** The web package has
  no DOM test environment, so switching, carrying words and the review screen were not clicked
  through.
- **The Marketing box in Ask records website-scoped messages only.** Whole-business messages are
  still written on the Marketing conversation page.
- **Two write rules on purpose.** Any member with access can use the assistant, whose changes wait
  for the owner. Only the designated marketing owner can write to Marketing, because that becomes
  durable business knowledge.
