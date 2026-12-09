import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { readProposal } from "@/lib/code-proposals";
import { patchPage } from "@/lib/code-preview";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";

import "../preview.css";

/**
 * A proposed change, shown where the owner already looks.
 *
 * The site's pages are static HTML, so the change is drawn by swapping the strings it touches in
 * the page the site serves today — no build, no wait, and nothing released. It is a sketch and
 * says so: what the owner approves is the change, and the pull request's build is what proves it.
 * The page never offers a way to go live; that stays a person's act.
 */
export default async function PreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; proposalId: string }>;
  searchParams: Promise<{ path?: string }>;
}) {
  const { customerId, proposalId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") notFound();

  const database = await db();
  const proposal = await readProposal(database, proposalId);
  if (!proposal || proposal.customer_id !== customerId) notFound();
  const site = await readSite(database, customerId);
  if (!site) notFound();

  const asked = (await searchParams).path ?? "/";
  const path = asked.startsWith("/") && !asked.startsWith("//") ? asked : "/";

  let sketch: string | null = null;
  let misses: string[] = [];
  let unreachable = false;
  if (proposal.preview) {
    try {
      const live = await fetch(new URL(path, site.url), {
        headers: { "user-agent": "WeAreHeadless/preview" },
        signal: AbortSignal.timeout(5_000),
        cache: "no-store",
      });
      if (live.ok) {
        const patched = patchPage(await live.text(), proposal.preview, site.url);
        sketch = patched.html;
        misses = patched.misses;
      } else {
        unreachable = true;
      }
    } catch {
      unreachable = true;
    }
  }

  return (
    <main className="pv">
      <header className="pv-head">
        <span className="pv-badge">Proposed · not live</span>
        <h1>{proposal.message}</h1>
        <p className="pv-sub">
          Nothing on your site changes until this is released. What you see below is a sketch of the change.
        </p>
      </header>

      {sketch ? (
        <div className="pv-frame">
          <div className="pv-bar">
            <span>Sketch of the change</span>
            <a href={new URL(path, site.url).toString()} target="_blank" rel="noreferrer">
              Open the live page
            </a>
          </div>
          {misses.length ? (
            <p className="pv-miss">
              This change could not be drawn: the words it replaces are not on the page as served today. The change itself is
              below.
            </p>
          ) : null}
          <iframe title="Sketch of the change" srcDoc={sketch} sandbox="" />
        </div>
      ) : (
        <p className="pv-miss">
          {unreachable
            ? "The site could not be reached just now, so the change could not be drawn. The change itself is below."
            : "This change came without a sketch, so there is nothing to show until it is built. The change itself is below."}
        </p>
      )}

      <details className="pv-diff" open>
        <summary>The change itself</summary>
        {proposal.files.map((file) => (
          <div key={file.path} className="pv-file">
            <span className="pv-path">{file.path}</span>
            <pre className="pv-remove">{file.find}</pre>
            <pre className="pv-add">{file.replace || "(removed)"}</pre>
          </div>
        ))}
      </details>

      <footer className="pv-actions">
        <a className="btn" href={proposal.url} target="_blank" rel="noreferrer">
          {proposal.pull_request ? "Open the pull request" : "Open the comparison"}
        </a>
        <span className="pv-note">
          {proposal.pull_request
            ? "A pull request is waiting for a person to review and release it."
            : "The branch is ready; the release is still a person's step."}
        </span>
      </footer>
    </main>
  );
}
