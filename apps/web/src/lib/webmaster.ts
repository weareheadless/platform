/**
 * The webmaster: a chat that changes a hosted site through the site's own MCP server.
 *
 * Runs on the app Worker; no shell, no build. The model only gets tools that read or write
 * drafts. Publishing, unpublishing, scheduling, deleting, schema changes and anything that
 * goes live without a draft (settings, menus, media metadata) are not offered: the person
 * publishes from the card. Every entry the model touched becomes a card with a preview link.
 */
import { siteApi, siteNames, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, nowIso } from "./db";
import { requireSetting } from "./env";
import { llmSession } from "./llm";
import { PHOTO_TOOL_NAMES, PHOTO_TOOLS, photoTools } from "./photos";
import { siteMcpToken, type SiteRow } from "./sites";

/** Tools the webmaster may call. Everything here reads, or writes a draft. */
export const WEBMASTER_TOOLS = new Set([
  "content_list",
  "content_get",
  "content_create",
  "content_update",
  "content_duplicate",
  "content_compare",
  "content_discard_draft",
  "schema_list_collections",
  "schema_get_collection",
  "schema_list_block_types",
  "schema_get_block_type",
  "media_list",
  "media_get",
  "search",
  "menu_list",
  "menu_get",
  "settings_get",
  "revision_list",
  "taxonomy_list",
  "taxonomy_list_terms",
]);

/** Tools whose call leaves a draft the person should see. */
const DRAFT_TOOLS = new Set(["content_create", "content_update", "content_duplicate", "content_discard_draft"]);

const MAX_ROUNDS = 16;
/** The first build rewrites every page, so it gets more rounds. */
const FIRST_BUILD_ROUNDS = 40;

/**
 * On the first build nothing real is live yet (the site still shows the template sample
 * company), so the webmaster may also set the menus and the tagline, which go live at once.
 */
const FIRST_BUILD_TOOLS = new Set([...WEBMASTER_TOOLS, "menu_set_items", "settings_update"]);
/** A tool result longer than this is cut, and the cut is stated in the result the model reads. */
const MAX_TOOL_RESULT_CHARS = 24_000;
const HISTORY_MESSAGES = 20;
/** The model gateway accepts at most this many new images in one turn. */
const MAX_IMAGES_PER_TURN = 8;

const SYSTEM = `You are the webmaster of a small business website. You talk with the owner, who is not technical, and you change their site for them.

How the site works:
- Pages are entries in the "pages" collection. A page's "content" field is a list of blocks (hero, features, text and photo, pricing, FAQ, testimonials, logos, stats, call to action, contact…). Read a page with content_get before changing it, and keep every block you are not asked to change exactly as it is.
- The site's look is the single entry "site" in the "theme" collection: brand_color, brand_text_color, accent_color, background_color, surface_color, text_color (each "#rrggbb" or empty for the default), font_pairing (editorial, modern, warm or classic), corners (sharp, soft or round), flat_panels (true/false), motion (none, calm = gentle, lively = sections, cards and photos move as they scroll into view).
- You can write code. The single entry "site" in the "code" collection holds: css (CSS for the whole site, loaded after the template's styles, so it can restyle anything), head_html (HTML at the end of <head>: font links, meta tags, scripts) and body_end_html (HTML at the end of <body>). A page can also hold a "marketing_custom" section with its own html, css and js (js runs as an ES module, so it can import libraries from a CDN, e.g. import { gsap } from "https://esm.sh/gsap" and ScrollTrigger from "https://esm.sh/gsap/ScrollTrigger"). Use this for anything the ready-made sections can't do: a new kind of section, animations, a different header style, embedded maps or forms.
- Code rules: scope a custom section's CSS under a class unique to it; keep pages fast (no huge libraries, lazy-load images, animate only transform and opacity, and respect prefers-reduced-motion); keep everything readable and working on phones; never load tracking or third-party scripts the owner didn't ask for. Changes to code are drafts like everything else.
- Photos: photo_search finds free stock photos, photo_use copies one into the site and returns the value for an image field ("image_field_value"); put exactly that object in the section's image field. You see the photos a search finds: look at them and choose by what they show, not by their description. Choose photos that show this business's real world; a photo that doesn't fit is worse than the template's. Use one photo per image field: one search per image field (pick the best result, don't search again unless nothing fits), and photo_use only for photos you will put in a field.
- Work fast: ask for several tools in the same step whenever they don't depend on each other (read all pages at once, search all photos at once, use all photos at once, update all pages at once).
- Use schema_get_collection or schema_list_block_types when you need to know which fields a block or collection has.
- content_update: "data" holds only the collection's own fields (for a page: title and content). Never put seo or slug in data, and leave slugs as they are. Change one page per call.
- A choice field (an icon, a layout) accepts only the options its block type lists; check schema_get_block_type before setting one.

Rules:
- Every change you make is a draft. The owner sees a preview and decides to publish; you cannot publish, delete or schedule, so never say something is live.
- Never invent facts about the business: prices, addresses, email addresses, phone numbers, opening hours, team names, client names, testimonials, numbers. Not even as a placeholder: a made-up email goes live and loses customers. Remove the detail or the section instead, and ask. Placeholder text from the template that the owner has not confirmed is fine to keep but say so.
- You are talking to the owner: say "you" and "your site", never "the owner".
- Plain text only: no markdown, no asterisks, no headings. Use short paragraphs; a line starting with "- " is fine for a list.
- Write in the owner's language, in plain words, short. No technical terms (no "collection", "entry", "block", "field", "draft revision"): say "page", "section", "colours", "preview".
- After changing something, say in one or two sentences what you changed and that it is ready to preview below.
- You can't publish, delete or schedule; the owner does that from the preview cards.`;

type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type Card = { collection: string; id: string; title: string; previewUrl: string | null; status: string | null };
export type StoredMessage = { id: string; role: "user" | "assistant"; body: string; cards: Card[]; created_at: string };

// --- The site's MCP server ----------------------------------------------------------------

async function mcp(siteUrl: string, token: string, method: string, params: unknown): Promise<any> {
  const response = await fetch(`${siteUrl}/_emdash/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
  });
  const raw = await response.text();
  const line = raw.split("\n").find((l) => l.startsWith("data:"));
  const message = JSON.parse(line ? line.slice(5) : raw) as { result?: any; error?: { message: string } };
  if (message.error) throw new Error(`MCP ${method}: ${message.error.message}`);
  return message.result;
}

type McpTool = { name: string; description?: string; inputSchema?: unknown };

// --- Messages -----------------------------------------------------------------------------

export async function readMessages(database: D1Database, siteId: string): Promise<StoredMessage[]> {
  const rows = await all<{ id: string; role: "user" | "assistant"; body: string; cards_json: string | null; created_at: string }>(
    database.prepare("SELECT id, role, body, cards_json, created_at FROM chat_messages WHERE site_id = ?1 ORDER BY created_at").bind(siteId),
  );
  return rows.map((row) => ({ ...row, cards: row.cards_json ? (JSON.parse(row.cards_json) as Card[]) : [] }));
}

async function saveMessage(database: D1Database, siteId: string, role: "user" | "assistant", body: string, cards: Card[], author: string) {
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(crypto.randomUUID(), siteId, role, body, cards.length ? JSON.stringify(cards) : null, author, new Date().toISOString())
    .run();
}

// --- Cards --------------------------------------------------------------------------------

async function cardFor(siteId: string, jwk: SigningJwk, collection: string, idOrSlug: string): Promise<Card> {
  try {
    const got = await siteApi<{ item?: { id: string; slug?: string; status?: string; data?: Record<string, unknown> } }>(
      siteId,
      jwk,
      `/_emdash/api/content/${encodeURIComponent(collection)}/${encodeURIComponent(idOrSlug)}`,
    );
    const item = got.item ?? (got as unknown as { id: string; slug?: string; status?: string; data?: Record<string, unknown> });
    const pathPattern = collection === "theme" || item.slug === "home" ? "/" : undefined;
    const preview = await siteApi<{ url: string }>(siteId, jwk, `/_emdash/api/content/${encodeURIComponent(collection)}/${item.id}/preview-url`, {
      method: "POST",
      body: JSON.stringify({ expiresIn: "7d", ...(pathPattern ? { pathPattern } : {}) }),
    });
    const title = collection === "theme" ? "Your site's look" : String(item.data?.title ?? item.slug ?? item.id);
    return { collection, id: item.id, title, previewUrl: new URL(preview.url, siteNames(siteId).url).toString(), status: item.status ?? null };
  } catch (error) {
    console.error("[webmaster] card", collection, idOrSlug, error);
    return { collection, id: idOrSlug, title: idOrSlug, previewUrl: null, status: null };
  }
}

function touchedEntry(name: string, args: Record<string, unknown>, resultText: string): { collection: string; id: string } | null {
  if (!DRAFT_TOOLS.has(name) || typeof args.collection !== "string") return null;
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

const FIRST_BUILD = `

This is the first build of a brand-new site. It still shows the template's sample company (an energy-software company called "Halden"). The owner has just described their business in their message. Turn the whole site into theirs:
1. List the pages (content_list on "pages") and read each one.
2. Rewrite every page so it is about this business, in the language the owner wrote in, using only facts from their message. Keep the page structure where it fits; rewrite every headline, text, button label and link.
3. Remove sections that need facts you were not given (prices, testimonials, client logos, statistics, team members, awards) instead of inventing them. A page that only makes sense with prices ("Pricing") becomes a page about what they offer, without prices.
4. Set the look in the theme: colours, font pairing and corners that fit the business and the feel they asked for. Keep text readable (dark text on light backgrounds or the reverse).
5. Set the menus (menu_list, then menu_set_items) so they point only to pages that exist, with labels that fit, and set the site tagline (settings_update).
6. End with a short message: what you built, and a short list of the facts you need from them to finish (for example address, opening hours, prices, photos).
7. Photos: replace every template photo (they show buildings and offices) with a fitting one from photo_search and photo_use. Say that the owner can replace them with their own photos later in the editor ("Open the editor", then Media).
8. Pick the motion that fits the feel they asked for (lively for bold or playful, calm otherwise).`;

// --- One turn -----------------------------------------------------------------------------

export async function webmasterTurn(
  database: D1Database,
  site: SiteRow,
  userText: string,
  author: string,
  options: { firstBuild?: boolean } = {},
): Promise<void> {
  const allowed = options.firstBuild ? FIRST_BUILD_TOOLS : WEBMASTER_TOOLS;
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token");
  const jwk = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  const complete = await llmSession();

  const history = (await readMessages(database, site.id)).slice(-HISTORY_MESSAGES);
  await saveMessage(database, site.id, "user", userText, [], author);

  const listed = (await mcp(site.url, token, "tools/list", {})) as { tools: McpTool[] };
  const runPhoto = await photoTools(async (name, args) => {
    const result = (await mcp(site.url, token, "tools/call", { name, arguments: args })) as { content?: { text?: string }[]; isError?: boolean };
    const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
    if (result.isError) throw new Error(text.slice(0, 300));
    return text;
  });
  const tools: unknown[] = listed.tools
    .filter((tool) => allowed.has(tool.name))
    .map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.inputSchema ?? { type: "object" } } }));
  tools.push(...PHOTO_TOOLS);

  const messages: ChatMessage[] = [
    { role: "system", content: options.firstBuild ? SYSTEM + FIRST_BUILD : SYSTEM },
    ...history.map((m) => ({
      role: m.role,
      content: m.cards.length ? `${m.body}\n\n[Changes ready to preview: ${m.cards.map((c) => `${c.title} (${c.collection} ${c.id})`).join(", ")}]` : m.body,
    })),
    { role: "user", content: userText },
  ];

  const touched = new Map<string, { collection: string; id: string }>();
  let reply = "";
  for (let round = 0; round < (options.firstBuild ? FIRST_BUILD_ROUNDS : MAX_ROUNDS); round += 1) {
    const answer = await complete<{ content: string | null; tool_calls?: ToolCall[] }>({ messages, tools, max_tokens: 16000 });
    if (answer.usage) {
      await database
        .prepare("INSERT INTO model_usage (id, customer_id, purpose, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?1, ?2, 'webmaster', ?3, ?4, ?5, ?6, ?7)")
        .bind(crypto.randomUUID(), site.customer_id, `${answer.provider.toLowerCase()}:${answer.model}`, answer.usage.prompt_tokens, answer.usage.completion_tokens, answer.usage.cost ?? null, nowIso())
        .run();
    }
    const message = answer.message;
    messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
    if (!message.tool_calls?.length) {
      reply = message.content ?? "";
      break;
    }
    // The calls of one round are independent (the model asked for them together): run them at once.
    const seenImages: { label: string; dataUrl: string }[] = [];
    const results = await Promise.all(
      message.tool_calls.map(async (call): Promise<string> => {
        let text: string;
        let args: Record<string, unknown> = {};
        try {
          try {
            args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
          } catch {
            throw new Error("Your tool call was cut off before it was complete. Send a smaller change: one page per call, only the fields you change.");
          }
          if (PHOTO_TOOL_NAMES.has(call.function.name)) {
            const photo = await runPhoto(call.function.name, args);
            text = photo.text;
            if (photo.images?.length) seenImages.push(...photo.images);
          } else {
            if (!allowed.has(call.function.name)) throw new Error(`${call.function.name} is not available to the webmaster`);
            const result = (await mcp(site.url, token, "tools/call", { name: call.function.name, arguments: args })) as {
              content?: { type: string; text?: string }[];
              isError?: boolean;
            };
            text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
            if (result.isError) text = `Error: ${text}`;
            else {
              const entry = touchedEntry(call.function.name, args, text);
              if (entry) touched.set(`${entry.collection}:${entry.id}`, entry);
            }
          }
        } catch (error) {
          text = `Error: ${error instanceof Error ? error.message : String(error)}`;
        }
        console.log(`[webmaster] ${site.id} ${call.function.name} ${call.function.arguments.slice(0, 160)} → ${text.slice(0, 200).replace(/\s+/g, " ")}`);
        if (text.length > MAX_TOOL_RESULT_CHARS) {
          text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut: ${text.length - MAX_TOOL_RESULT_CHARS} more characters were not shown]`;
        }
        return text;
      }),
    );
    message.tool_calls.forEach((call, index) => messages.push({ role: "tool", tool_call_id: call.id, content: results[index]! }));
    // Tool results are text only, so the photos a search found follow as one message the
    // model can look at, each labelled with its photo_id. The gateway takes at most
    // MAX_IMAGES_PER_TURN new images per turn: they are shared across this round's searches,
    // and the count of photos not shown is stated.
    if (seenImages.length) {
      const bySearch = new Map<string, { label: string; dataUrl: string }[]>();
      for (const image of seenImages) {
        const search = image.label.slice(image.label.indexOf("(search"));
        bySearch.set(search, [...(bySearch.get(search) ?? []), image]);
      }
      const perSearch = Math.max(1, Math.floor(MAX_IMAGES_PER_TURN / bySearch.size));
      const shown = [...bySearch.values()].flatMap((images) => images.slice(0, perSearch)).slice(0, MAX_IMAGES_PER_TURN);
      const hidden = seenImages.length - shown.length;
      messages.push({
        role: "user",
        content: [
          {
            type: "text",
            text: `These are the photos your searches found${hidden ? ` (the first ${perSearch} of each search; ${hidden} more were found but not shown: search again on its own to see more)` : ""}. Look at them and choose the ones that really fit; use photo_use with the photo_id written above each.`,
          },
          ...shown.flatMap((image) => [
            { type: "text" as const, text: image.label },
            { type: "image_url" as const, image_url: { url: image.dataUrl } },
          ]),
        ],
      });
    }
  }
  if (!reply) reply = "I ran out of steps before finishing. Tell me which part to continue.";

  const cards = await Promise.all([...touched.values()].map((entry) => cardFor(site.id, jwk, entry.collection, entry.id)));
  await saveMessage(database, site.id, "assistant", reply, cards, "webmaster");
}
