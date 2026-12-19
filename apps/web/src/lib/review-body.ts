/**
 * The body a review is frozen with, and the one encoding it is digested in.
 *
 * This module is deliberately pure: it imports nothing — not Next, not `@opennextjs/cloudflare`,
 * not the app — so the same functions build the same body where neither framework nor a database
 * exists. `./review-content.ts` uses them for a real review, and
 * `packages/sites/scripts/proof-parity.mjs` uses them to capture a live site's snapshot under plain
 * Node, so there is exactly one assembly rather than a copy that drifts from it.
 *
 * **It is given published data.** This module has no status logic and no idea what a draft is: the
 * reader (`readLive`) has already chosen the published version of every entry, and a snapshot that
 * carried a draft would mean a reader let one through. An entry handed in is emitted; refusing a
 * draft is the caller's rule, and it belongs where the data is read.
 *
 * The body is deterministic — entries keep the API's own collection order, collections and menus
 * by name, menu items in their own order, no timestamps of its own, no request ids — so two reads
 * of unchanged content name one digest, and that digest is what binds the frozen content to the
 * revision that shows it. Determinism holds because that order is a function of the content, not
 * because anything is sorted here: the same published content is listed in the same order twice.
 */

/** One menu as the front reads it: named, and its items in the order it stores them. */
export type ReviewMenuItem = {
  id: string;
  label: string;
  url: string;
  target?: string;
  titleAttr?: string;
  cssClasses?: string;
  children?: ReviewMenuItem[];
};
export type ReviewMenu = { name: string; label?: string; items: ReviewMenuItem[] };

/** The front's content, keyed the way it asks for it: a collection, then an entry's id. */
export type ReviewContentBody = {
  settings: Record<string, unknown>;
  menus: Record<string, ReviewMenu>;
  entries: Record<string, { id: string; data: Record<string, unknown> }[]>;
};

/**
 * One published entry as the reader hands it over: the item's own top-level slug and publication
 * time beside its live `data` (never null — an entry with no live data is not published content).
 */
export type ReviewBodyEntry = {
  collection: string;
  id: string;
  slug?: string | null;
  publishedAt?: string | null;
  data: Record<string, unknown>;
};

/** One menu as the site stores it: named, and its items as the site keeps them. */
export type ReviewBodyMenu = { name: string; label?: string; locale?: string; items: Record<string, unknown>[] };

export type ReviewBodyInput = {
  settings: Record<string, unknown>;
  menus: readonly ReviewBodyMenu[];
  entries: readonly ReviewBodyEntry[];
  /** Collections' `url_pattern`s, by collection slug; a reference resolves only with one. */
  patterns?: ReadonlyMap<string, string>;
};

export const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * One entry's `data`, carrying the two fields the frozen front resolves by.
 *
 * `front/src/kit/dev-content.ts` answers a detail route with
 * `entries.find((entry) => entry?.data?.slug === slug)`, so the slug has to be inside `data`: an
 * entry without one can never be reached in a review, however right its content is. That reader
 * also orders an `entries` read by `data.published_at`, so a list without it draws in the wrong
 * order. EmDash states both at the top level of the item; a value already in `data` is kept when
 * the item has none, and an item with neither stays without one — a missing slug is a fact about
 * that entry, and the parity gate is what reports it, never a value invented here.
 */
export function entryData(entry: ReviewBodyEntry): Record<string, unknown> {
  const data: Record<string, unknown> = { ...entry.data };
  const slug = textOf(entry.slug) ?? textOf(data.slug);
  if (slug) data.slug = slug;
  const publishedAt = textOf(entry.publishedAt) ?? textOf(data.published_at);
  if (publishedAt) data.published_at = publishedAt;
  return data;
}

/**
 * A menu item's link, in the shape the front draws (`{id,label,url,children}`), from the shape the
 * site stores (a custom URL, or a reference to an entry of a collection).
 *
 * The engine resolves a reference through the collection's own `url_pattern`, so this does too,
 * and never invents one: an item whose target is not published, whose collection has no pattern,
 * or whose pattern uses a token not filled here is left out (the engine drops it as well, because
 * a menu link to a route the site does not serve is worse than no link).
 */
export function linkOf(
  item: Record<string, unknown>,
  slugs: ReadonlyMap<string, string>,
  patterns: ReadonlyMap<string, string>,
): string | null {
  if (item.type === "custom") return textOf(item.customUrl);
  const collection = textOf(item.referenceCollection);
  const id = textOf(item.referenceId);
  if (!collection || !id) return null;
  const slug = slugs.get(`${collection}:${id}`);
  const pattern = patterns.get(collection);
  if (!slug || !pattern) return null;
  const url = pattern.replaceAll("{slug}", encodeURIComponent(slug)).replaceAll("{id}", encodeURIComponent(id));
  // A token this cannot fill (`{year}` and the like) names a route it cannot know: no link, no guess.
  return url.includes("{") ? null : url;
}

/** One menu: its items as a tree, in stored order, with each item's link resolved. */
export function menuOf(
  menu: ReviewBodyMenu,
  slugs: ReadonlyMap<string, string>,
  patterns: ReadonlyMap<string, string>,
): ReviewMenu {
  const children = new Map<string | null, Record<string, unknown>[]>();
  for (const item of menu.items) {
    const parent = textOf(item.parentId);
    children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  const build = (parent: string | null): ReviewMenuItem[] =>
    (children.get(parent) ?? []).flatMap((item) => {
      const id = textOf(item.id);
      const url = linkOf(item, slugs, patterns);
      // An item with no id cannot be referenced and one with no link cannot be drawn: either way
      // it is not part of the document, and an item under it has no parent to hang from.
      if (!id || !url) return [];
      const kids = build(id);
      return [
        {
          id,
          label: textOf(item.label) ?? "",
          url,
          ...(textOf(item.target) ? { target: textOf(item.target)! } : {}),
          ...(textOf(item.titleAttr) ? { titleAttr: textOf(item.titleAttr)! } : {}),
          ...(textOf(item.cssClasses) ? { cssClasses: textOf(item.cssClasses)! } : {}),
          ...(kids.length ? { children: kids } : {}),
        },
      ];
    });
  const items = build(null);
  const label = textOf(menu.label);
  return { name: menu.name, ...(label ? { label } : {}), items };
}

/**
 * The body, from the site's published content as the reader read it.
 *
 * Collections are named and sorted; each collection keeps the API's own listing order
 * (`published_at` desc), which is the order the engine's list page draws — sorting by id would
 * reverse it. Menus are keyed by name, the way the front asks for one; a site that publishes two
 * locales of one menu names a different document for each request, and the snapshot has one slot,
 * so the later locale in a fixed order wins and the same site always produces the same body.
 */
export function buildBody({ settings, menus, entries, patterns = new Map() }: ReviewBodyInput): ReviewContentBody {
  // Only what this body carries can be a menu's link target: a slug is gathered from the published
  // entries alone, so an item pointing at anything else is dropped rather than pointed at a 404.
  const slugs = new Map<string, string>();
  for (const entry of entries) {
    const slug = entry.slug ?? textOf(entry.data.slug);
    if (slug) slugs.set(`${entry.collection}:${entry.id}`, slug);
  }

  const byCollection = new Map<string, { id: string; data: Record<string, unknown> }[]>();
  for (const entry of entries) {
    const list = byCollection.get(entry.collection) ?? [];
    /* The front draws a detail link as `${base}/${entry.id}` and builds its canonical from the same
       value (`front/src/components/blocks/Collection.astro`, `[slug].astro`), so what the contract
       calls an entry's `id` is its **slug** — that is what the engine answers, and the parity run
       showed the difference: the review drew `/products/01M9RK…` where the site drew
       `/products/parity-alpha`. An entry with no slug keeps the item's own id: nothing is invented,
       and a collection that genuinely has no slugs is a fact the parity gate reports. */
    const slug = textOf(entry.slug) ?? textOf(entry.data.slug);
    list.push({ id: slug ?? entry.id, data: entryData(entry) });
    byCollection.set(entry.collection, list);
  }
  const entriesBody: ReviewContentBody["entries"] = {};
  for (const collection of [...byCollection.keys()].sort()) {
    entriesBody[collection] = byCollection.get(collection) ?? [];
  }

  const menusBody: ReviewContentBody["menus"] = {};
  const ordered = [...menus].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.locale ?? "").localeCompare(b.locale ?? ""),
  );
  for (const menu of ordered) menusBody[menu.name] = menuOf(menu, slugs, patterns);

  return { settings, menus: menusBody, entries: entriesBody };
}

/** Code point order, which is what the runtime's `sort_keys=True` sorts by. */
export const byCodePoint = (a: string, b: string): number => {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = left[index]!.codePointAt(0)! - right[index]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
};

/**
 * One number, as Python's `json.dumps` prints it.
 *
 * A JSON number with no `.` and no `e` is an **int** to Python and prints as its digits; every
 * other number is a **float** and prints with `repr`. JavaScript has one number kind, so the wire
 * text the two sides agree on is what decides: `String` already prints every integral value below
 * 1e21 as its digits, which Python reads back as that int and prints unchanged, so those are
 * emitted as they are. Every other value is printed by JavaScript with a `.` or an `e` — a float to
 * Python — and this reproduces the float `repr` instead: the shortest digits that round-trip
 * (`toExponential` with no argument), scientific when the decimal exponent is below -4 or at least
 * 16, fixed otherwise, an integral float keeping its `.0`, and at least two exponent digits.
 *
 * `1e-7` is the difference that matters: JavaScript prints `1e-7`, Python prints `1e-07`, and the
 * runtime refuses the digest over the first because it does not describe the bytes it stores.
 */
function pythonNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e21) return String(value);
  const [mantissa = "", exponent = "0"] = value.toExponential().split("e");
  const digits = mantissa.replace("-", "").replace(".", "");
  const exp = Number(exponent);
  const sign = value < 0 ? "-" : "";
  // The value is 0.<digits> × 10^point; Python calls this `decpt` and switches form around it.
  const point = exp + 1;
  if (point > -4 && point <= 16) {
    if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
    if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}.0`;
    return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  const head = digits.length > 1 ? `${digits.charAt(0)}.${digits.slice(1)}` : digits;
  return `${sign}${head}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
}

/**
 * The one canonical encoding of the body, byte for byte what the workspace runtime re-encodes
 * before it verifies the digest (`revisions.review_json`):
 *
 *   json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
 *
 * So: object keys sorted by code point at every level (inside arrays of objects too), no
 * whitespace between tokens, strings escaped only where JSON requires and non-ASCII left as raw
 * UTF-8, numbers as Python prints them (`pythonNumber`), absent fields not emitted at all. A
 * digest over any other encoding is a review the runtime refuses, so this is the only encoder the
 * digest may use.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Review content cannot carry a non-finite number.");
    return pythonNumber(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(byCodePoint);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error(`Review content cannot carry a ${typeof value}.`);
}
