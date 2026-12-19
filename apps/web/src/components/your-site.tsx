import Link from "next/link";
import { retrySiteAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { Icon } from "@/components/icon";
import { RefreshWhile } from "@/components/refresh-while";
import { StartCreating } from "@/components/start-creating";
import { STEP_WORDS, type SiteRow } from "@/lib/sites";
import type { DesignManifest } from "@platform/sites";
import "@/components/setup-workspace.css";

const ORDER = ["database", "assets", "worker", "first request", "setup", "sign in", "design", "mcp token"];

export function YourSite({
  customerId,
  site,
  // Kept for existing callers; the intake is now the single place for site creation.
  customerName: _customerName,
  designs: _designs,
}: {
  customerId: string;
  site: SiteRow | null;
  customerName?: string;
  designs?: Record<string, DesignManifest>;
}) {
  if (!site) {
    return (
      <section className="start">
        <h1 className="start-title">Create your website</h1>
        <p className="start-lead">Start with a short conversation about your business. Your answers are saved as you go and become the brief for your site.</p>
        <Link className="btn" href={`/c/${customerId}/site/new`}>
          Tell us about your business <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
        </Link>
        <p className="start-lead" style={{ marginTop: "1rem" }}>
          Already have a site on Wix Headless? <Link href={`/c/${customerId}/site/connect`}>Connect it instead</Link> and we work on it where it is.
        </p>
      </section>
    );
  }

  if (site.status === "creating") {
    const done = ORDER.indexOf(site.step ?? "") + 1;
    return (
      <section className="start" aria-live="polite">
        <StartCreating customerId={customerId} siteId={site.id} />
        <RefreshWhile />
        <h1 className="start-title">Putting your site online…</h1>
        <p className="start-lead">{STEP_WORDS[site.step ?? "start"] ?? "Working"}. We&apos;ll show the site here when provisioning finishes.</p>
        {done > 0 ? <progress max={ORDER.length} value={done} className="start-progress" aria-label="Recorded provisioning steps" /> : null}
      </section>
    );
  }

  if (site.status === "failed") {
    return (
      <section className="panel">
        <h2 className="panel-title">
          <Icon name="website" size={18} /> Your site didn&apos;t finish
        </h2>
        <p className="heads-up">Something went wrong while building it. Trying again starts over cleanly.</p>
        {site.error ? <p className="note" style={{ marginTop: "0.5rem" }}>{site.error}</p> : null}
        <form action={retrySiteAction.bind(null, customerId, site.id)} style={{ marginTop: "1rem" }}>
          <button className="btn" type="submit">
            Try again <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
          </button>
        </form>
      </section>
    );
  }

  return null;
}
