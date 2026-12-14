/**
 * One real, immutable preview revision: the site's own source, prepared and served.
 *
 * The preview used to be a patch — the live page with the change's CSS added and the words it
 * replaces swapped in — so anything structural (an element the change adds, a rule it deletes, a
 * script it edits, a route it introduces, a CMS-driven block) either did not appear or appeared
 * wrong, and the window and the assistant's pictures could disagree about what they showed. The
 * workspace prepares the repository's own source as one revision and serves it from the site's own
 * runtime; this is that revision as the dashboard reads and passes it on.
 *
 * Three things must not be confused, and Slice A separated them:
 *   - conversation progress (what the chat is doing),
 *   - the preview revision (which built document the window draws),
 *   - the access credential (the signed capability that lets the frame read it).
 *
 * The identity is the revision's own name — its base commit and the content of its snapshot — so
 * two readers naming it are talking about one document. It is recorded with the change when the
 * turn finishes, and the frame resolves the live state from the workspace, which is what tells a
 * preparing revision from a ready one and a failed one from either.
 */

export type RevisionState = "preparing" | "prepared" | "failed" | "absent";

export type PreviewRevision = {
  /** The revision's own name. Two readers that agree on it are looking at one document. */
  identity: string;
  state: RevisionState;
  /** The commit the snapshot was taken from. */
  baseCommit: string | null;
  /**
   * The exact Git tree of the workspace's immutable source snapshot, when the workspace states
   * it. Absent when the runtime does not expose one: callers must never fill it from the base
   * commit, which names a different object and not the reviewed tree.
   */
  tree?: string | null;
  /** Every file the revision differs in, with how (`modified`, `added`, `deleted`, `untracked`). */
  manifest: { path: string; change: string }[];
  manifestTotal: number | null;
  /** Why preparation failed, in the workspace's own words. Never a guess. */
  error: string | null;
  preparedAt: string | null;
};

const states: RevisionState[] = ["preparing", "prepared", "failed", "absent"];

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * A revision as the workspace reports it, or nothing.
 *
 * Nothing is the honest answer for anything that does not carry an identity: a content change has
 * no source revision, an older row has none stored, and a shape this code does not know must not
 * be dressed up as a revision. `identity` is required, so an absent one is not a revision.
 */
export function readRevision(value: unknown): PreviewRevision | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const identity = text(raw.identity);
  if (!identity) return null;
  const state = typeof raw.state === "string" && (states as string[]).includes(raw.state) ? (raw.state as RevisionState) : "absent";
  const manifest = Array.isArray(raw.manifest)
    ? raw.manifest
        .map((entry) => (entry && typeof entry === "object" ? (entry as { path?: unknown; change?: unknown }) : null))
        .flatMap((entry) => (entry && text(entry.path) ? [{ path: String(entry.path), change: String(entry.change ?? "modified") }] : []))
        .slice(0, 100)
    : [];
  const total = Number(raw.manifest_total ?? raw.manifestTotal);
  const prepared = text(raw.prepared_at ?? raw.preparedAt);
  const tree = text(raw.tree ?? raw.source_tree ?? raw.sourceTree);
  return {
    identity,
    state,
    baseCommit: text(raw.base_commit ?? raw.baseCommit),
    ...(tree ? { tree } : {}),
    manifest,
    manifestTotal: Number.isFinite(total) ? total : manifest.length,
    error: text(raw.error),
    preparedAt: prepared,
  };
}

/** Whether the workspace can serve this revision's source right now. */
export function ready(revision: PreviewRevision | null | undefined): boolean {
  return revision?.state === "prepared";
}

/** The revision in a few characters, for a label or a data attribute. */
export function shortIdentity(identity: string | null | undefined): string {
  const name = String(identity ?? "");
  return name.startsWith("rev-") ? name.slice(4, 10) : name.slice(0, 6);
}

/**
 * What to say about a revision that is not being served.
 *
 * A failure is said, not hidden: the last good preview stays in the window and this is why the
 * newest change is not the one being shown.
 */
export function stateNote(revision: PreviewRevision | null | undefined): string | null {
  if (!revision) return null;
  if (revision.state === "preparing") return "Preparing your change as a revision of the site's own code…";
  if (revision.state === "failed") {
    return `The newest change could not be prepared as a revision${revision.error ? `: ${revision.error}` : "."} The preview below is the last one that could.`;
  }
  return null;
}

/**
 * What the labelled approximation says about itself, in the document and in the window.
 *
 * The patch lane is kept only while a real revision is not available, and it must never read as the
 * site built from your source. It is not verified and it is not publish-ready.
 */
export const APPROXIMATION_LABEL =
  "This is an approximation: your live page with this change's words and styles applied, not a build of your site's own source. An element the change adds, a rule it removes or a script it edits will not appear here. It is not verified and it cannot be released.";

