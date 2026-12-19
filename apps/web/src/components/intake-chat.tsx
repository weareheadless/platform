import { createSiteFromProfileAction, intakeFinishAction, intakePhotoAction, intakeRemovePhotoAction, intakeReplyAction } from "@/app/c/[customerId]/site/new/actions";
import { ChatForm } from "@/components/chat-form";
import type { BusinessProfile, IntakeMessage } from "@/lib/profile";
import "@/components/setup-workspace.css";

/**
 * The intake: a conversation, not a form.
 *
 * The owner answers one question at a time, in their own words, and can send photos of the
 * business as they go. Everything is stored as it arrives; at the end they see what we understood
 * and can build the site from it. The same record is what the SEO lane and the webmaster work
 * from later, so nothing is asked twice.
 */
export function IntakeChat({
  customerId,
  profile,
  messages,
  notice,
}: {
  customerId: string;
  profile: BusinessProfile;
  messages: IntakeMessage[];
  notice?: string;
}) {
  const ready = profile.status === "ready" && Boolean(profile.brief);
  const answered = messages.some((message) => message.role === "owner");
  const briefFacts = (
    <dl>
      <dt>Business</dt>
      <dd>{profile.name ?? "not named"}</dd>
      {profile.services.length ? <><dt>What you offer</dt><dd>{profile.services.join(", ")}</dd></> : null}
      {profile.audience ? <><dt>Who it is for</dt><dd>{profile.audience}</dd></> : null}
      {profile.market ? <><dt>Where</dt><dd>{profile.market}</dd></> : null}
      {profile.brand_voice ? <><dt>How it should sound</dt><dd>{profile.brand_voice}</dd></> : null}
      {profile.goals.length ? <><dt>The site should</dt><dd>{profile.goals.join(", ")}</dd></> : null}
      {profile.facts.length ? <><dt>Facts you gave</dt><dd>{profile.facts.join(" · ")}</dd></> : null}
      <dt>Photos</dt>
      <dd>{profile.photos.length ? `${profile.photos.length} from you` : "none yet — stock photos will be used, and you can add your own in Content"}</dd>
    </dl>
  );

  return (
    <section className="start intake">
      <header className="intake-heading">
        <h1 className="start-title">Tell me about your business</h1>
        <p className="start-lead">Your answers shape the site and are saved as you go. Answer a line at a time, or paste everything at once — I&apos;ll read it and ask only what&apos;s missing. It&apos;s the same conversation once your site is ready, so none of this is asked twice.</p>
      </header>
      {notice === "free-limit" ? (
        <p className="heads-up">
          You already have your free sites. Add a plan to one of them, or delete one, then come back and build this one.
        </p>
      ) : null}

      <div className="intake-conversation">
        <ol className="chat-log" aria-label="Business setup conversation">
          {messages.map((message) => (
            <li key={message.id} className="chat-msg" data-role={message.role}>
              <p className="chat-body">{message.body}</p>
            </li>
          ))}
        </ol>
        <ChatForm action={intakeReplyAction.bind(null, customerId)} placeholder="Type your answer…" />
        {!ready && answered ? (
          <form action={intakeFinishAction.bind(null, customerId)} className="intake-finish">
            <button type="submit" className="btn btn-quiet">
              That&apos;s everything — show me what you understood
            </button>
          </form>
        ) : null}
      </div>

      <aside className="intake-review" aria-label="Brief and photos">
        {ready ? (
          <>
            <section className="intake-summary-desktop" aria-label="Your business brief">
              <h2 className="display-xs">Your brief</h2>
              {briefFacts}
              <p className="muted small">To correct something, tell me in the conversation before building.</p>
            </section>
            <details className="intake-summary-mobile">
              <summary><span>Review the brief</span><span className="intake-summary-hint">Business details, goals and facts</span></summary>
              <div className="intake-summary-content">
                {briefFacts}
                <p className="muted small">To correct something, tell me in the conversation before building.</p>
              </div>
            </details>
          </>
        ) : <p className="intake-review-prompt">Your brief will appear here as we go.</p>}

      <div className="intake-photos">
        <h2>Photos</h2>
        <p className="muted small">Optional · JPG, PNG, WebP or AVIF · up to 6 MB each</p>
        {profile.photos.length ? (
          <ul className="intake-photo-list">
            {profile.photos.map((photo) => (
              <li key={photo.key}>
                <span>{photo.alt ?? photo.filename}</span>
                <form action={intakeRemovePhotoAction.bind(null, customerId, profile.id, photo.key)}>
                  <button type="submit" className="btn btn-quiet">
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        ) : null}
        <form action={intakePhotoAction.bind(null, customerId)} className="intake-photo-form">
          <label>
            <span>Add photos</span>
            <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/avif" multiple />
          </label>
          <label htmlFor="intake-photo-alt">Description <small>(optional)</small></label>
          <input id="intake-photo-alt" type="text" name="alt" maxLength={300} placeholder="What does it show?" />
          <button type="submit" className="btn">
            Add photos
          </button>
        </form>
      </div>

      {ready ? (
        <form action={createSiteFromProfileAction.bind(null, customerId)} className="intake-build">
          <button className="btn btn-primary" type="submit">Build my site</button>
        </form>
      ) : null}
      </aside>
    </section>
  );
}
