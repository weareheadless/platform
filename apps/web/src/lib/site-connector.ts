/**
 * One seam for every kind of site.
 *
 * The platform used to have exactly one kind of site: the EmDash stack it provisions, reached
 * through the site's MCP endpoint with tools, snapshots and undo. A site that already exists on
 * Wix Headless is a second kind, and the webmaster, the reader and the autopilot must not grow
 * a second code path for it. They ask this module for a connector and call tools by name.
 *
 * The capabilities are part of the answer, not a footnote: a headless Wix site keeps its page
 * text in code, so "change the About page's second paragraph" is refused with a reason rather
 * than attempted. A connector that cannot do something says so in the same place a connector
 * that can says how.
 */
import type { D1Database } from "./d1";
import { mcp } from "./webmaster";
import { siteMcpToken, type SiteRow } from "./sites";
import { codeConfigured, codePropose, codeRead, codeTree } from "./site-code";
import { createProposal } from "./code-proposals";
import { readPreview } from "./code-preview";
import { pluginOf, wixContentDestination } from "./wix-content-destination";
import { wixDataClient } from "./wix-data-client";
import {
  WIX_CAPABILITIES,
  wixConnection,
  wixGet,
  wixMedia,
  wixPages,
  wixPosts,
  wixQuery,
  wixReadPage,
  wixCollections,
  markBlocked,
  WixError,
  type WixCredential,
} from "./connectors/wix-headless";

export type ToolSpec = { name: string; description?: string; inputSchema?: unknown };

export type Capabilities = {
  /** Can the connector list and read the site's pages? */
  pages: "read" | "none";
  /** Where page copy lives: writable through tools, a deploy, or nowhere. */
  pageCopy: "write" | "deploy" | "none";
  /** Kinds of content the connector can write. */
  content: readonly string[];
  /** Per-item SEO (a blog post's title and description). */
  itemSeo: boolean;
  /** The site's own source can be read (lib/site-code.ts): a layout answer, not a guess. */
  codeRead: boolean;
  /** Site-wide words the owner sees everywhere: the header's name and tagline. */
  siteText: boolean;
  /** A static page's title and description. */
  pageSeo: boolean;
  publish: "api" | "release" | "none";
  verify: "http" | "api";
  snapshot: "provider" | "own-writes" | "none";
};

export type Connector = {
  provider: "emdash" | "wix";
  capabilities: Capabilities;
  /** Every tool the provider offers, in the shape the model takes. */
  tools: ToolSpec[];
  /** Tools that only read. The reader's set is built from this. */
  readOnly: Set<string>;
  /** Call one tool. Throws with the site's own error text when the call fails. */
  call(name: string, args: Record<string, unknown>): Promise<string>;
  /** The site's published URLs, for a page list that costs no model round. */
  pages(): Promise<{ url: string; path: string }[]>;
  /** A rendered page: what a visitor (and a verifier) sees. */
  page(url: string): Promise<{ url: string; status: number; title: string; description: string | null; text: string; jsonLd: number }>;
  /** The one fact about this provider the model must not get wrong. */
  note: string;
};

/** The EmDash reader's tool set. A write is not in it, by construction. */
const EMDASH_READ = new Set([
  "content_list",
  "content_get",
  "content_compare",
  "schema_list_collections",
  "schema_get_collection",
  "schema_list_block_types",
  "schema_get_block_type",
  "menu_list",
  "menu_get",
  "settings_get",
  "taxonomy_list",
  "taxonomy_list_terms",
  "media_list",
  "media_get",
  "search",
  "revision_list",
]);

/**
 * SITE-STANDARD rules 1 and 2: page copy, design/theme and site-wide code are the front's source,
 * never CMS entries. The assistant's CMS write tools refuse these collections; a page edit is a
 * code edit through the workspace and the owner's press.
 */
export const FORBIDDEN_CMS_COLLECTIONS = new Set(["pages", "theme", "code"]);
const CMS_WRITE_TOOLS = new Set([
  "content_create",
  "content_update",
  "content_duplicate",
  "content_discard_draft",
  "content_delete",
  "content_publish",
  "content_unpublish",
  "menu_set_items",
  "menu_update",
]);

export function refuseNonCollectionWrite(tool: string, args: Record<string, unknown>): void {
  if (!CMS_WRITE_TOOLS.has(tool)) return;
  const collection = typeof args.collection === "string" ? args.collection : "";
  if (collection && FORBIDDEN_CMS_COLLECTIONS.has(collection)) {
    throw new Error(
      `"${collection}" is not a CMS collection in this site standard: page copy, theme and code are the site's source. Change them as a code edit (preview, then the owner's press), not as a CMS entry.`,
    );
  }
}

const EMDASH_CAPABILITIES: Capabilities = {
  pages: "read",
  pageCopy: "deploy",
  content: ["products", "posts", "faqs", "testimonials", "listings", "places", "signals", "datasets"],
  itemSeo: true,
  siteText: false,
  codeRead: false,
  pageSeo: true,
  publish: "api",
  verify: "http",
  snapshot: "provider",
};

const EMDASH_NOTE = "";

/** A Wix tool result is text; keep it in the same size band as the site's own answers. */
const WIX_RESULT_CAP = 120_000;

const wixText = (value: unknown): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > WIX_RESULT_CAP ? `${text.slice(0, WIX_RESULT_CAP)}\n\n[cut at ${WIX_RESULT_CAP} characters]` : text;
};

const WIX_TOOLS: ToolSpec[] = [
  {
    name: "page_list",
    description: "List the site's published pages and their URLs (from its sitemap).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "page_read",
    description: "Read one rendered page: its title, meta description, text and structured data. This is what a visitor sees.",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "The page URL" } }, required: ["url"] },
  },
  {
    name: "schema_list_collections",
    description: "List the site's CMS collections.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "content_list",
    description: "List items in a CMS collection.",
    inputSchema: {
      type: "object",
      properties: { collection: { type: "string" }, limit: { type: "number" } },
      required: ["collection"],
    },
  },
  {
    name: "content_get",
    description: "Read one CMS item by id.",
    inputSchema: { type: "object", properties: { collection: { type: "string" }, id: { type: "string" } }, required: ["collection", "id"] },
  },
  {
    name: "content_create",
    description: "Create a CMS item as a draft, in a collection that keeps drafts. Nothing is live: the owner publishes it in Wix.",
    inputSchema: { type: "object", properties: { collection: { type: "string" }, data: { type: "object" } }, required: ["collection", "data"] },
  },
  {
    name: "content_update",
    description: "Update fields on a CMS item as a draft, in a collection that keeps drafts. Only the fields you send change; nothing is live until the owner publishes it in Wix.",
    inputSchema: {
      type: "object",
      properties: { collection: { type: "string" }, id: { type: "string" }, data: { type: "object" } },
      required: ["collection", "id", "data"],
    },
  },
  {
    name: "blog_list",
    description: "List the site's blog posts.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "media_list",
    description: "List the site's media library.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "search",
    description: "Search the site's content by text: CMS items and blog posts.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, collection: { type: "string" } }, required: ["query"] },
  },
];

/** The repository's source, when this site has one mapped and a credential configured. */
const CODE_TOOLS: ToolSpec[] = [
  {
    name: "code_tree",
    description:
      "List the files of the site's own source repository (read-only). The pages are drawn by this code, so it is where a layout, header or menu answers lives.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Only paths under this folder, e.g. src/components" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "code_read",
    description:
      "Read one file of the site's source, with line numbers (read-only). Read the file before saying how something is built, and name the lines in your answer.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "code_propose",
    description:
      "Propose a change to the site's source as a pull request: one exact replacement per file. Nothing goes live — a release still has to be made. Read the file first; the text being replaced must appear exactly once.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "One line: what the change does" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: { path: { type: "string" }, find: { type: "string" }, replace: { type: "string" } },
            required: ["path", "find", "replace"],
          },
        },
        preview: {
          type: "object",
          description:
            "How the live page will look after the change, so the owner can see it at once, without a build. That preview is drawn by substituting strings in the page the site serves today, so it needs the words that actually differ: for a change to how something looks, put the new rule in `css` and give no html swap at all (the words are the same, only set differently — a swap that changes nothing draws nothing). Give an html swap only when words change, and each `find` must appear exactly once in the served page.",
          properties: {
            html: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  find: { type: "string", description: "Text that appears exactly once in the page as served today" },
                  replace: { type: "string", description: "What it becomes" },
                },
                required: ["find", "replace"],
              },
            },
            css: { type: "string", description: "The CSS the change adds or replaces, e.g. the one rule that sets the spacing. This is what draws a look change." },
          },
        },
      },
      required: ["message", "files"],
    },
  },
];

const WIX_READ = new Set(["page_list", "page_read", "schema_list_collections", "content_list", "content_get", "blog_list", "media_list", "search", "code_tree", "code_read"]);

/** The one paragraph the model is given about this provider. Exported so a test can pin it. */
export const WIX_NOTE = `This site is on Wix Headless. Its pages and its header are built from code, so their text, layout and routes are a release, not an edit: say plainly that a page-text or header change needs the site's code. What you can change here is the site's CMS collections, as drafts: a collection that keeps drafts takes your change as a draft, and the owner publishes it in Wix. A collection that keeps no drafts refuses the write: say so plainly, and that the change needs drafts turned on for that collection or the owner to make it in Wix. So say the draft is ready for her to publish in Wix — never that it is done or live. You cannot publish or unpublish.
The code that draws the pages is in this site's repository, and it is readable here: code_tree lists its files and code_read opens one with line numbers. Read it before you say how anything is built or why it looks the way it does — the header, the menu, a breakpoint, a section. Name the file and the lines, then write the change itself with code_propose: one exact replacement per file, as a pull request. Include its preview: the words the page shows now and what they become, so the owner can look at the change at once — a proposal without one shows her only the code. That is a proposal and you must say so — the site changes only when the change is released, and you must never say it is live.
A design ask — "space the letters out", "the line under the name should fill the width", "the menu is too small on an iPad" — is one CSS rule in the file that draws it. Read that file, change the rule itself with code_propose (one exact replacement: the rule, never the whole file or the whole component), and put the new rule in \`css\` with a sentence on what looks different. The page you changed is rendered back to you, cropped to that rule, with its measurements — the same picture she sees. You are the one who can look at it, so look before you answer.
What is NOT in the CMS: the header and the footer (the words, the menu, the phone numbers, a new page) and every page's own copy. Those are code, and changing them needs a release. Never stop at "it can't be done here": say precisely what the code does now and what it should do instead. If the site has no repository mapped, say you cannot see the code rather than guessing.
Blog posts can be read (blog_list, or page_read on the post's URL) but not changed yet. Never claim a page was changed when the change was to content.`;

/** Said instead of the code paragraph's tools: the capability is optional per site. */
export const CODE_UNAVAILABLE_NOTE = `

This site's code is not available to you: the platform has no GitHub credential, or no repository is mapped. You cannot read the files or propose a change. Say so plainly when it matters, and say what you would need to see — do not guess what the code says.`;

function wixConnector(database: D1Database, site: SiteRow, credential: WixCredential, siteRef: string, codeRepo: string | null, hooks: ConnectorHooks = {}): Connector {
  /* The source is readable only when this site's repository is known AND the platform holds a
     GitHub credential. The repository is the tenant's mapping; the credential is optional, so a
     site without one keeps every other tool and is told plainly that its code cannot be read. */
  const codeTools = codeRepo ? CODE_TOOLS : [];

  /* A CMS write is a draft the owner publishes in Wix (ARCHITECTURE rule 8), through the content
     destination's own Draft Items lane. A collection without Draft Items has no draft surface for
     an edit to a live item, so the write is refused rather than made live. */
  const draft = async (name: "content_create" | "content_update", args: Record<string, unknown>): Promise<string> => {
    const collectionId = String(args.collection ?? "");
    const data = (args.data ?? {}) as Record<string, unknown>;
    if (!collectionId) throw new Error("Name the collection to write a draft in.");
    const collection = await wixDataClient(credential).getCollection(collectionId);
    if (pluginOf(collection) !== "draft-items") {
      throw new Error(
        `The ${collectionId} collection keeps no drafts in Wix, so a change there would be live at once. Nothing was written: say that this change needs drafts turned on for that collection, or the owner to make it in Wix.`,
      );
    }
    const fields = Object.entries(data).map(([slot, value]) => {
      if (value !== null && typeof value === "object") throw new Error(`"${slot}" is not a text, number, date or yes/no value, so it cannot be written here. Nothing was written.`);
      return { slot, value: value === null || value === undefined ? "" : String(value) };
    });
    const written = await wixContentDestination({
      mapping: { siteId: site.id, siteRef, collectionId, draftsCollectionId: null, visibilitySlot: null, domain: site.url },
      credential,
    }).write({
      target: { reference: site.id, collection: collectionId, entryId: name === "content_update" ? String(args.id ?? "") || null : null, baseRevision: null },
      artifact: { title: "", body: "", locale: "", locales: [], hash: "", fields },
      kind: "collection_entry",
      operationKey: crypto.randomUUID(),
      expectedBaseRevision: null,
      action: "draft",
    });
    if (written.state !== "written") throw new Error(`Wix did not take the draft (${written.code})${written.detail ? `: ${written.detail}` : ""}. Nothing was written.`);
    if (written.live) throw new Error(`Wix made ${collectionId}/${written.entryId} live instead of a draft.`);
    return wixText({
      draft: true,
      collection: collectionId,
      id: written.entryId,
      fields: Object.keys(data),
      note: "Saved as a draft. Nothing on the live site has changed: say the draft is ready for the owner to publish in Wix, never that it is live or done.",
    });
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    try {
      refuseNonCollectionWrite(name, args);
      switch (name) {
        case "page_list": {
          const pages = await wixPages(site.url);
          return wixText({ pages: pages.map((page) => page.path), count: pages.length });
        }
        case "page_read": {
          const page = await wixReadPage(String(args.url || site.url));
          return wixText(page);
        }
        case "schema_list_collections": {
          return wixText({ collections: await wixCollections(credential) });
        }
        case "content_list": {
          const items = await wixQuery(credential, String(args.collection), { limit: Number(args.limit ?? 20) });
          return wixText({ items, count: items.length });
        }
        case "content_get": {
          return wixText({ item: await wixGet(credential, String(args.collection), String(args.id)) });
        }
        case "content_create":
        case "content_update":
          return await draft(name, args);
        case "content_publish":
        case "content_unpublish":
          throw new Error("Publishing is the owner's, in Wix: you cannot publish or unpublish. Nothing was changed.");
        case "blog_list": {
          return wixText({ posts: await wixPosts(credential, { limit: Number(args.limit ?? 20) }) });
        }
        case "media_list": {
          return wixText({ files: await wixMedia(credential, Number(args.limit ?? 24)) });
        }
        case "code_tree": {
          if (!codeRepo) throw new Error("this site's code is not readable: no repository is mapped or the platform has no GitHub credential");
          return wixText(await codeTree(codeRepo, String(args.path ?? ""), Number(args.limit ?? 250)));
        }
        case "code_read": {
          if (!codeRepo) throw new Error("this site's code is not readable: no repository is mapped or the platform has no GitHub credential");
          return wixText(await codeRead(codeRepo, String(args.path ?? "")));
        }
        case "code_propose": {
          if (!codeRepo) throw new Error("this site's code is not readable, so nothing can be proposed");
          const files = ((args.files ?? []) as { path?: string; find?: string; replace?: string }[]).map((file) => ({
            path: String(file.path ?? ""),
            find: String(file.find ?? ""),
            replace: String(file.replace ?? ""),
          }));
          const message = String(args.message ?? "A change from the owner's conversation");
          const proposed = await codePropose(codeRepo, files, message);
          const preview = readPreview(args.preview);
          /* The row is what the owner is shown: the branch, the sketch and the approval record.
             A proposal with no sketch still exists; the page then shows the diff alone. */
          const proposal = await createProposal(database, {
            site_id: site.id,
            customer_id: site.customer_id,
            message,
            branch: proposed.branch,
            url: proposed.url,
            pull_request: proposed.pullRequest,
            files,
            preview,
            author: null,
          });
          hooks.onProposal?.(proposal.id);
          return wixText({
            ...proposed,
            previewUrl: `/c/${site.customer_id}/preview/${proposal.id}`,
            note: proposed.pullRequest
              ? "Proposed, not live: a pull request is waiting for a person, and the site changes only when it is released. The owner can already see the change at previewUrl; say in one sentence what it does and that it is waiting, and do not paste markup."
              : "Proposed, not live: the branch is ready and the link opens the comparison; the site changes only when it is released. The owner can already see the change at previewUrl; say in one sentence what it does and that it is waiting, and do not paste markup.",
          });
        }
        case "search": {
          const query = String(args.query ?? "").toLowerCase();
          if (!query) throw new Error("search needs a query");
          const collections = args.collection ? [String(args.collection)] : (await wixCollections(credential)).map((collection) => collection.id).slice(0, 6);
          const hits: unknown[] = [];
          for (const collection of collections) {
            const items = await wixQuery(credential, collection, { limit: 100 }).catch(() => []);
            for (const item of items) {
              if (JSON.stringify(item.data).toLowerCase().includes(query)) hits.push({ collection, ...item });
              if (hits.length >= 20) break;
            }
            if (hits.length >= 20) break;
          }
          const posts = (await wixPosts(credential, { limit: 100 }).catch(() => [])).filter(
            (post) => `${post.title} ${post.excerpt ?? ""}`.toLowerCase().includes(query),
          );
          return wixText({ hits, posts: posts.slice(0, 10) });
        }
        default:
          throw new Error(`${name} is not available on this site`);
      }
    } catch (error) {
      if (error instanceof WixError && error.isAuth) await markBlocked(database, site.id, error);
      throw error;
    }
  };
  return {
    provider: "wix",
    capabilities: WIX_CAPABILITIES as unknown as Capabilities,
    tools: [...WIX_TOOLS, ...codeTools],
    readOnly: WIX_READ,
    call,
    pages: () => wixPages(site.url),
    page: (url: string) => wixReadPage(url),
    note: WIX_NOTE + (codeTools.length ? "" : CODE_UNAVAILABLE_NOTE),
  };
}

/** Label and content tools whose call would write a published entry in one step. */
const EMDASH_DRAFT_WRITES = new Set(["content_create", "content_update", "content_duplicate"]);
/** Publishing and unpublishing are the owner's approval, never an assistant tool call. */
const EMDASH_HELD_BY_APPROVAL = new Set(["content_publish", "content_unpublish"]);

/**
 * The assistant's write guard for the EmDash MCP tool call.
 *
 * EmDash's `content_create` and `content_update` accept `status: "published"` and `publishedAt`
 * and act on them immediately: an assistant call carrying that status bypassed the draft hold
 * and put a page live before the owner saw it (superincompetence `/chat`, 18 Dec 2026). So the
 * assistant's writes are always drafts: a non-draft status or a publication time is refused with
 * what the model can correct, `status: "draft"` is kept on a create (EmDash needs it to stage a
 * draft revision; omitting it creates an entry with no revision, which cannot be approved or
 * published) and stripped on an update (omitted stages a draft there), and
 * publishing/unpublishing is not offered at all. Owner-approved replay never passes through
 * here: a held change publishes through the draft gateway.
 */
export function sanitizeEmdashAgentCall(name: string, args: Record<string, unknown>): Record<string, unknown> {
  refuseNonCollectionWrite(name, args);
  if (EMDASH_HELD_BY_APPROVAL.has(name)) {
    throw new Error(`${name} is not available to the assistant: changes are saved as drafts and the owner approves them.`);
  }
  if (!EMDASH_DRAFT_WRITES.has(name)) return args;
  const clean = { ...args };
  if ("status" in clean) {
    const status = clean.status;
    if (status !== undefined && status !== null && status !== "draft") {
      throw new Error('status must be "draft" or omitted: the assistant saves drafts only, and the owner approves what goes live.');
    }
    delete clean.status;
  }
  if ("publishedAt" in clean) {
    const publishedAt = clean.publishedAt;
    if (publishedAt !== undefined && publishedAt !== null && publishedAt !== "") {
      throw new Error("publishedAt is not available to the assistant: the owner approves when a change goes live.");
    }
    delete clean.publishedAt;
  }
  if (name === "content_create") clean.status = "draft";
  return clean;
}

function emdashConnector(site: SiteRow, token: string, tools: ToolSpec[]): Connector {
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const safe = sanitizeEmdashAgentCall(name, args);
    const result = (await mcp(site.url, token, "tools/call", { name, arguments: safe })) as { content?: { text?: string }[]; isError?: boolean };
    const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
    if (result.isError) throw new Error(text.slice(0, 300));
    return text;
  };
  return {
    provider: "emdash",
    capabilities: EMDASH_CAPABILITIES,
    tools,
    readOnly: EMDASH_READ,
    call,
    pages: async () => {
      // Pages are code, not CMS entries: read them from the site's own sitemap.
      try {
        const response = await fetch(`${site.url}/sitemap.xml`, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) return [];
        const xml = await response.text();
        const paths = new Set<string>();
        for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
          try {
            const url = new URL(match[1]!);
            if (url.origin === new URL(site.url).origin) paths.add(url.pathname || "/");
          } catch {}
        }
        return [...paths].map((path) => ({ url: `${site.url}${path}`, path }));
      } catch {
        return [];
      }
    },
    page: async (url: string) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      const html = await response.text();
      const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return { url, status: response.status, title: "", description: null, text: text.slice(0, 24_000), jsonLd: 0 };
    },
    note: EMDASH_NOTE,
  };
}

/** A write the model wanted to make, kept until the owner approves it. */
export type HeldCall = {
  /**
   * `publish_draft` is the hosted site's case: the turn already saved a new version in the CMS,
   * and a publish is what would put it on the live site. The rest are a connected site's calls,
   * which replay through its connector.
   */
  tool:
    | "content_create"
    | "content_update"
    | "content_publish"
    | "content_unpublish"
    | "publish_draft"
    | "menu_set_items"
    | "menu_update";
  /** What the connector would be called with, exactly. */
  args: Record<string, unknown>;
  /** Strings on the page now and what they become: the sketch, derived from the item itself. */
  swaps: { find: string; replace: string; all?: boolean }[];
  /** The values those fields held when it was prepared; applying refuses if they have moved. */
  expect?: Record<string, unknown>;
  /** One row per field the change would set, in the owner's words. */
  edits?: { label: string; before: string; after: string }[];
};

/** The connector that serves this site. Throws when the site's connection is not usable. */
export type ConnectorHooks = {
  /** Called with the id of a proposal the model just made, so the turn can show it. */
  onProposal?: (id: string) => void;
  /** Called with the id of every write the turn made: the undo point of that turn. */
  onWrite?: (id: string) => void;
};

export async function connectorFor(database: D1Database, site: SiteRow, hooks: ConnectorHooks = {}): Promise<Connector> {
  if (site.provider === "wix") {
    const connection = await wixConnection(database, site.id);
    if (!connection) throw new Error("This site's Wix connection is missing or was disconnected.");
    if (connection.status === "blocked") throw new Error("Wix no longer accepts this site's credentials. Reconnect it in Settings.");
    /* The code is an option, never a requirement: no mapping or no credential simply means the
       assistant is told it cannot read the source, and everything else still works. */
    const codeRepo = site.code_repo && (await codeConfigured()) ? site.code_repo : null;
    return wixConnector(database, site, connection.credential, connection.siteRef, codeRepo, hooks);
  }
  if (site.provider === "worker") {
    throw new Error("This site is hosted on its own Worker and has no CMS connector here.");
  }
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("this site has no webmaster token, so it cannot be read");
  const listed = (await mcp(site.url, token, "tools/list", {})) as { tools?: ToolSpec[] };
  return emdashConnector(site, token, listed.tools ?? []);
}
