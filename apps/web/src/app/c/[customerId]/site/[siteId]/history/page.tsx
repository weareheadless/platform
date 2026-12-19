import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readHistory } from "@/lib/site-history";
import { readSiteForCustomer } from "@/lib/sites";

import { undoHistoryAction } from "./actions";
import "./history.css";

/**
 * Every change made to a connected site, newest first, with one button to put each back.
 *
 * The record has existed since the connector was built — one row per write with the value it
 * replaced — but nothing read it, so the only undo was the chat's quiet button on the last turn.
 * This is the list, and it is also where an owner recovers from a mistake she only notices a day
 * later.
 */
const when = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default async function SiteHistoryPage({ params }: { params: Promise<{ customerId: string; siteId: string }> }) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const entries = await readHistory(database, site.id, 20);

  return (
    <section className="hist">
      <header className="hist-head">
        <Link className="hist-back" href={`/c/${customerId}/site/${site.id}/edit`}>
          ← Website
        </Link>
        <h1>Changes to your site</h1>
        <p className="muted small">Newest first. Roll a change back and the change before it stays as it is.</p>
      </header>

      {entries.length ? (
        <ol className="hist-list">
          {entries.map((entry) => {
            if (entry.kind === "release") {
              const isRollback = entry.releaseKind === "rollback";
              return (
                <li className="hist-entry" key={`release:${entry.id}`}>
                  <div className="hist-when">
                    <span>{when(entry.at)}</span>
                    <span className="muted">{entry.author === "webmaster" ? "by the assistant" : "by you"}</span>
                  </div>
                  <div className="hist-edits">
                    <p className="hist-title">{entry.title}</p>
                    <div className="hist-edit">
                      <span className={isRollback ? "hist-label" : "hist-after"}>{isRollback ? "Rollback" : "Published"}</span>
                      {isRollback ? <span className="muted small">Rolled back to an earlier release</span> : null}
                    </div>
                    {entry.href ? (
                      <Link className="hist-label" href={entry.href}>
                        View the review
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            }
            return (
              <li className="hist-entry" key={entry.ids.join("-")}>
                <div className="hist-when">
                  <span>{when(entry.at)}</span>
                  <span className="muted">{entry.author === "webmaster" ? "by the assistant" : "by you"}</span>
                </div>
                <div className="hist-edits">
                  <p className="hist-title">{entry.title}</p>
                  {entry.edits.slice(0, 6).map((edit, index) => (
                    <div className="hist-edit" key={`${edit.label}:${index}`}>
                      <span className="hist-label">{edit.label}</span>
                      {edit.before ? <span className="hist-before">{edit.before}</span> : null}
                      <span className="hist-after">{edit.after || "(empty)"}</span>
                    </div>
                  ))}
                  {entry.edits.length > 6 ? <span className="muted small">+{entry.edits.length - 6} more fields</span> : null}
                  {entry.edits.length === 0 ? <span className="muted small">A change this cannot describe.</span> : null}
                </div>
                <form action={undoHistoryAction.bind(null, customerId, site.id, entry.ids.join(","))}>
                  <button className="hist-undo" type="submit">
                    Roll back
                  </button>
                </form>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="hist-empty">No changes yet. When the assistant or you change something, it appears here with a way back.</p>
      )}
    </section>
  );
}
