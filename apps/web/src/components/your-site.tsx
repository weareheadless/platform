import { createSiteAction, openEditorAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { Icon } from "@/components/icon";
import { RefreshWhile } from "@/components/refresh-while";
import { STEP_WORDS, type SiteRow } from "@/lib/sites";

const ORDER = ["database", "assets", "worker", "first request", "setup", "sign in", "mcp token"];

export function YourSite({ customerId, customerName, site }: { customerId: string; customerName: string; site: SiteRow | null }) {
  if (!site) {
    return (
      <section className="panel">
        <h2 className="panel-title">
          <Icon name="website" size={18} /> A website, hosted by us
        </h2>
        <p className="muted">Tell us about your business. We build your site from it in about two minutes, and you can change everything afterwards by chatting.</p>
        <form action={createSiteAction.bind(null, customerId)} className="brief-form">
          <label>
            <span>Your business name</span>
            <input name="name" className="chat-input" defaultValue={customerName} maxLength={120} required />
          </label>
          <label>
            <span>What do you do, and for whom?</span>
            <textarea
              name="about"
              className="chat-input"
              rows={4}
              maxLength={3000}
              required
              placeholder="For example: a family bakery making sourdough and pastries every morning, for people in the neighbourhood and cafés nearby."
            />
          </label>
          <label>
            <span>Where are you? (optional)</span>
            <input name="where" className="chat-input" maxLength={200} placeholder="City or area, or online only" />
          </label>
          <fieldset>
            <legend>How should it feel?</legend>
            {["Warm and friendly", "Clean and modern", "Elegant", "Bold and playful"].map((feel, index) => (
              <label key={feel} className="choice-pill">
                <input type="radio" name="feel" value={feel} defaultChecked={index === 0} /> {feel}
              </label>
            ))}
          </fieldset>
          <button className="btn" type="submit">
            Create my site <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
          </button>
        </form>
      </section>
    );
  }

  if (site.status === "creating") {
    const done = ORDER.indexOf(site.step ?? "") + 1;
    return (
      <section className="panel" aria-live="polite">
        <RefreshWhile />
        <h2 className="panel-title">
          <Icon name="website" size={18} /> Building your site…
        </h2>
        <p>{STEP_WORDS[site.step ?? "start"] ?? "Working"}</p>
        <progress max={ORDER.length} value={done} style={{ width: "100%", marginTop: "0.75rem" }} />
      </section>
    );
  }

  if (site.status === "failed") {
    return (
      <section className="panel">
        <h2 className="panel-title">
          <Icon name="website" size={18} /> Your site didn't finish
        </h2>
        <p className="heads-up">Something went wrong while building it. Trying again starts over cleanly.</p>
        {site.error ? <p className="note" style={{ marginTop: "0.5rem" }}>{site.error}</p> : null}
        <form action={createSiteAction.bind(null, customerId)} style={{ marginTop: "1rem" }}>
          <button className="btn" type="submit">
            Try again <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
          </button>
        </form>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2 className="panel-title">
        <Icon name="website" size={18} /> Your site is live
      </h2>
      <p>
        <a href={site.url} target="_blank" rel="noreferrer">
          {site.url.replace(/^https:\/\//, "")}
        </a>
      </p>
      <form action={openEditorAction.bind(null, customerId)} style={{ marginTop: "1rem" }}>
        <button className="btn btn-small" type="submit">
          Open the editor <span className="btn-arrow"><Icon name="arrow" size={12} /></span>
        </button>
      </form>
    </section>
  );
}
