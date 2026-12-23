/**
 * What a turn shows and how page sections are merged: the cards under an answer, and splitting one
 * page's writing across writers. Split out of webmaster.ts; behaviour is unchanged.
 */
import { siteApi, type SigningJwk } from "@platform/sites";
import { type Card, DRAFT_TOOLS } from "./webmaster-prompts";

// --- Cards --------------------------------------------------------------------------------

export async function cardFor(siteId: string, jwk: SigningJwk, collection: string, idOrSlug: string): Promise<Card> {
  try {
    const got = await siteApi<{ item?: { id: string; slug?: string; status?: string; data?: Record<string, unknown> } }>(
      siteId,
      jwk,
      `/_emdash/api/content/${encodeURIComponent(collection)}/${encodeURIComponent(idOrSlug)}`,
    );
    const item = got.item ?? (got as unknown as { id: string; slug?: string; status?: string; data?: Record<string, unknown> });
    const title = collection === "theme" ? "Your site's look" : collection === "code" ? "Your site's code" : String(item.data?.title ?? item.slug ?? item.id);
    return { collection, id: item.id, title, previewUrl: null, status: item.status ?? null };
  } catch (error) {
    console.error("[webmaster] card", collection, idOrSlug, error);
    return { collection, id: idOrSlug, title: idOrSlug, previewUrl: null, status: null };
  }
}

export function touchedEntry(name: string, args: Record<string, unknown>, resultText: string): { collection: string; id: string } | null {
  if (!DRAFT_TOOLS.has(name) || typeof args.collection !== "string") return null;
  // Discarding a draft does not publish anything for the owner to approve.
  if (name === "content_discard_draft") return null;
  if (name === "content_create" || name === "content_duplicate") {
    try {
      const parsed = JSON.parse(resultText) as { item?: { id?: string }; id?: string };
      const id = parsed.item?.id ?? parsed.id;
      if (id) return { collection: args.collection, id };
    } catch {
      return null;
    }
    return null;
  }
  return typeof args.id === "string" ? { collection: args.collection, id: args.id } : null;
}

/**
 * EmDash's `content_update` does not merge a blocks field by `_key`: it validates the array it
 * was given and stores that array, so blocks the model left out are deleted. (Measured on a
 * disposable site: one block sent, six of the page's seven gone.) A block is a strict schema
 * too, so a block sent with only the field it changes is refused outright.
 *
 * Both are facts about the site's API, not judgements, so they are handled here: the model sends
 * the blocks it changes, and this puts them into the page's current content by `_key`, keeping
 * every block it did not mention exactly as it was. A block sent whole replaces its own; a block
 * sent with a few fields keeps its other fields from the one stored.
 */
export type Block = Record<string, unknown> & { _key?: string };

export function mergeBlocks(current: unknown, incoming: unknown): { merged: Block[]; changed: string[]; added: number } | null {
  if (!Array.isArray(current) || !Array.isArray(incoming)) return null;
  if (!current.some((block) => typeof (block as Block)?._key === "string")) return null;
  const written = incoming as Block[];
  if (!written.every((block) => block && typeof block === "object")) return null;

  const replaced = new Set<string>();
  const merged = (current as Block[]).map((block) => {
    const key = typeof block._key === "string" ? block._key : null;
    const replacement = key ? written.find((candidate) => candidate._key === key) : undefined;
    if (!key || !replacement) return block;
    replaced.add(key);
    // The stored block first, then the fields the model sent: a partial block keeps the rest.
    return { ...block, ...replacement };
  });
  // A block the page does not have yet (no _key, or a key that is not there) is appended, never
  // dropped: it is content the model wrote.
  const appended = written.filter((block) => typeof block._key !== "string" || !replaced.has(block._key));
  merged.push(...appended);

  const changed = written.filter((block) => typeof block._key === "string" && replaced.has(block._key)).map((block) => block._key as string);
  return { merged, changed, added: appended.length };
}

// --- Splitting one page's writing across writers ------------------------------------------
//
// The home page is the longest page of the first build: seven to nine sections written in one
// content_update is most of the build's time. So its sections are split into a few contiguous
// groups and written in parallel, then joined back into the one page and saved once. The model
// still decides what every section says and whether one goes; the split is transport (which
// blocks go to which writer) and the join is arithmetic (merge by `_key`).

/** The blocks of a page, each carrying its `_key` (see mergeBlocks). */
export type PageBlocks = Block[];

/**
 * Split a page's blocks into at most `maxGroups` contiguous groups, balanced by block count.
 * Position only: it says which writer owns which sections, never what a section means.
 */
export function partitionSections(blocks: PageBlocks, maxGroups: number): PageBlocks[] {
  const groups = Math.max(1, Math.min(maxGroups, blocks.length));
  if (groups <= 1) return [blocks];
  const out: PageBlocks[] = [];
  let index = 0;
  for (let left = groups; left > 0; left -= 1) {
    const size = Math.ceil((blocks.length - index) / left);
    out.push(blocks.slice(index, index + size));
    index += size;
  }
  return out;
}

/**
 * Check one writer's reply against the group it owns. Every block of the group must come back, in
 * the page's order, each with its `_type`, `_version` and `_key`: a writer never drops or reorders
 * a section. A block the brief says to remove comes back as `{"_key": "…", "remove": true}` so it
 * is still present and code, not the writer, removes it. A block from another writer's group is
 * refused; a block the page does not have yet is new content and is kept (appended by mergeBlocks).
 * Returns the blocks to merge and the keys to remove, or the reason the reply was refused.
 */
export function validateSectionGroup(
  group: PageBlocks,
  returned: unknown,
  pageKeys: Set<string>,
): { blocks: PageBlocks; removed: string[] } | { error: string } {
  if (!Array.isArray(returned)) return { error: "your reply was not a list of sections" };
  const order = group.map((block) => String(block._key));
  const mine = new Set(order);
  const seen = new Set<string>();
  let lastIndex = -1;
  const blocks: PageBlocks = [];
  const removed: string[] = [];
  for (const raw of returned) {
    if (!raw || typeof raw !== "object") return { error: "one of your sections was not an object" };
    const block = raw as Block;
    const key = typeof block._key === "string" ? block._key : null;
    if (key && mine.has(key)) {
      if (seen.has(key)) return { error: `"${key}" appears twice` };
      const at = order.indexOf(key);
      if (at < lastIndex) return { error: "your sections are out of the page's order" };
      lastIndex = at;
      seen.add(key);
      if ((block as { remove?: unknown }).remove === true) {
        removed.push(key);
        continue;
      }
      if (typeof block._type !== "string" || block._version === undefined) return { error: `"${key}" must keep its _type and _version` };
      const original = group[order.indexOf(key)]!;
      if (block._type !== original._type) return { error: `"${key}" is a ${String(original._type)} section; keep its _type` };
      blocks.push(block);
      continue;
    }
    if (key && pageKeys.has(key)) return { error: `"${key}" belongs to another writer; write only your own sections` };
    // A section the page does not have yet (a new key, or none at all): new content, kept.
    if (typeof block._type !== "string") return { error: "a new section needs its _type" };
    blocks.push(block);
  }
  const missing = order.filter((key) => !seen.has(key));
  if (missing.length) return { error: `these sections of your group are missing: ${missing.join(", ")}` };
  return { blocks, removed };
}

/**
 * Whether a write is an edit of the page (merge by `_key`) or the page's new content. The model
 * says so with the tool's own `replaceBlocks`, which EmDash requires for a keyless array
 * anyway: a keyless edit would be refused, so nothing is guessed from the shape of the array.
 */
export function isPageEdit(args: Record<string, unknown>): boolean {
  if (args.replaceBlocks === true) return false;
  const data = args.data as Record<string, unknown> | undefined;
  const blocks = data?.[BLOCKS_FIELD];
  return Array.isArray(blocks) && blocks.some((block) => typeof (block as Block)?._key === "string");
}

/** The fields a draft call changed, for the model to read instead of its saved entry. */
function changedFields(data: Record<string, unknown>): string[] {
  return Object.keys(data).filter((field) => field !== "_rev");
}

/**
 * What the model reads after a write, instead of the whole saved entry. The entire entry was
 * 5 k tokens of echo for a change of six words, and it invited a loop: rewrite the page, read
 * the page, rewrite it. The confirmation names what changed and carries the new `_rev`, so the
 * next call on the same entry still works without reading it again.
 */
export function confirmation(name: string, collection: string, saved: { item?: { id?: string; status?: string; data?: Record<string, unknown> }; _rev?: string }, args: Record<string, unknown>, blocks?: { changed: string[]; added: number; replacement?: string[] }): string {
  const item = saved.item;
  const title = String(item?.data?.title ?? (args.data as Record<string, unknown> | undefined)?.title ?? args.id ?? "");
  const fields = args.data && typeof args.data === "object" ? changedFields(args.data as Record<string, unknown>) : [];
  const parts = [`${name === "content_create" ? "Created" : "Saved"} ${collection} ${item?.id ?? args.id}${title ? ` ("${title}")` : ""}.`];
  if (fields.length) parts.push(`Fields changed: ${fields.join(", ")}.`);
  if (blocks?.replacement) {
    // A replacement is the page's new content: the model needs the keys to edit it next.
    parts.push(`The page now has these blocks, in this order: ${blocks.replacement.join(", ")}. Everything else was removed.`);
  } else if (blocks) {
    const said = blocks.changed.join(", ") || "none";
    parts.push(`Blocks changed: ${said}${blocks.added ? `, ${blocks.added} new block(s) added` : ""}. Every block you did not name is unchanged.`);
  }
  parts.push(`Status: ${item?.status ?? "unchanged"}.${saved._rev ? ` _rev for your next call on this entry: ${saved._rev}` : ""}`);
  return parts.join(" ");
}

/** Entries whose content is a blocks field of the page, so a write to them is a block edit. */
export const BLOCKS_FIELD = "content";
