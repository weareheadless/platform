import { createSiteAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { Icon } from "@/components/icon";
import { RefreshWhile } from "@/components/refresh-while";
import { STEP_WORDS, type SiteRow } from "@/lib/sites";

const ORDER = ["database", "assets", "worker", "first request", "setup", "sign in", "mcp token"];

export function YourSite({ customerId, customerName, site }: { customerId: string; customerName: string; site: SiteRow | null }) {
  if (!site) {
    return (
      <section className="start">
        <h1 className="start-title">Let&apos;s make your website</h1>
        <p className="start-lead">Tell us about your business in your own words. Your site goes online in seconds, then you change anything by chatting. Free to build and use.</p>
        <form action={createSiteAction.bind(null, customerId)} className="brief-form">
          <label>
            <span>Your business name</span>
            <input name="name" className="chat-input" defaultValue={customerName} maxLength={120} required />
          </label>
          <label>
            <span>What do you do, for whom, and where?</span>
            <textarea
              name="about"
              className="chat-input"
              rows={5}
              maxLength={3000}
              required
              autoFocus
              placeholder="For example: a family bakery in Lyon making sourdough and pastries every morning, for people in the neighbourhood and cafés nearby. We also take orders for birthday cakes."
            />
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
            Create my website <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
          </button>
        </form>
      </section>
    );
  }

  if (site.status === "creating") {
    const done = ORDER.indexOf(site.step ?? "") + 1;
    return (
      <section className="start" aria-live="polite">
        <RefreshWhile />
        <h1 className="start-title">Putting your site online…</h1>
        <p className="start-lead">{STEP_WORDS[site.step ?? "start"] ?? "Working"}. This takes about 20 seconds; then you&apos;ll see your site and can start changing it.</p>
        <progress max={ORDER.length} value={done} className="start-progress" />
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

  return null;
}
