import { createSiteAction, openEditorAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { Icon } from "@/components/icon";
import { RefreshWhile } from "@/components/refresh-while";
import { STEP_WORDS, type SiteRow } from "@/lib/sites";

const ORDER = ["database", "assets", "worker", "first request", "setup", "sign in", "mcp token"];

export function YourSite({ customerId, site }: { customerId: string; site: SiteRow | null }) {
  if (!site) {
    return (
      <section className="panel">
        <h2 className="panel-title">
          <Icon name="website" size={18} /> A website, hosted by us
        </h2>
        <p className="muted">We set it up in about 20 seconds. You can change everything afterwards by chatting.</p>
        <form action={createSiteAction.bind(null, customerId)} style={{ marginTop: "1rem" }}>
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
