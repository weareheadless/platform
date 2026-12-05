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
import { requireSetting, setting } from "./env";
import { siteMcpToken, type SiteRow } from "./sites";

export const WEBMASTER_MODEL = "anthropic/claude-sonnet-5.5";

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
/** A tool result longer than this is cut, and the cut is stated in the result the model reads. */
const MAX_TOOL_RESULT_CHARS = 24_000;
const HISTORY_MESSAGES = 20;

const SYSTEM = `You are the webmaster of a small business website. You talk with the owner, who is not technical, and you change their site for them.

How the site works:
- Pages are entries in the "pages" collection. A page's "content" field is a list of blocks (hero, features, text and photo, pricing, FAQ, testimonials, logos, stats, call to action, contact…). Read a page with content_get before changing it, and keep every block you are not asked to change exactly as it is.
- The site's look is the single entry "site" in the "theme" collection: brand_color, brand_text_color, accent_color, background_color, surface_color, text_color (each "#rrggbb" or empty for the default), font_pairing (editorial, modern, warm or classic), corners (sharp, soft or round), flat_panels (true/false).
- Use schema_get_collection or schema_list_block_types when you need to know which fields a block or collection has.

Rules:
- Every change you make is a draft. The owner sees a preview and decides to publish; you cannot publish, delete or schedule, so never say something is live.
- Never invent facts about the business: prices, addresses, phone numbers, opening hours, team names, client names, testimonials, numbers. If you need one, ask. Placeholder text from the template that the owner has not confirmed is fine to keep but say so.
- You are talking to the owner: say "you" and "your site", never "the owner".
- Plain text only: no markdown, no asterisks, no headings. Use short paragraphs; a line starting with "- " is fine for a list.
- Write in the owner's language, in plain words, short. No technical terms (no "collection", "entry", "block", "field", "draft revision"): say "page", "section", "colours", "preview".
- After changing something, say in one or two sentences what you changed and that it is ready to preview below.
- If a request needs something you cannot do (publishing, a new kind of section, a new font, photos you don't have, the header or footer layout), say so plainly and suggest what you can do.`;

type ChatMessage =
  | { role: "system" | "user"; content: string }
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

/**
 * Prompt caching: mark the system prompt (which, with the tools, is the same on every call)
 * and the newest message, so each round of the tool loop pays full price only for what is new.
 */
function withCacheMarks(messages: ChatMessage[]): unknown[] {
  const mark = (text: string) => [{ type: "text", text, cache_control: { type: "ephemeral" } }];
  const last = messages.length - 1;
  return messages.map((message, index) => {
    if (index === 0 && message.role === "system") return { ...message, content: mark(message.content) };
    if (index === last && (message.role === "user" || message.role === "tool") && message.content) return { ...message, content: mark(message.content) };
    return message;
  });
}

// --- One turn -----------------------------------------------------------------------------

export async function webmasterTurn(database: D1Database, site: SiteRow, userText: string, author: string): Promise<void> {
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token");
  const jwk = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  const apiKey = await requireSetting("OPENROUTER_API_KEY");
  const model = (await setting("WEBMASTER_MODEL")) ?? WEBMASTER_MODEL;

  const history = (await readMessages(database, site.id)).slice(-HISTORY_MESSAGES);
  await saveMessage(database, site.id, "user", userText, [], author);

  const listed = (await mcp(site.url, token, "tools/list", {})) as { tools: McpTool[] };
  const tools = listed.tools
    .filter((tool) => WEBMASTER_TOOLS.has(tool.name))
    .map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.inputSchema ?? { type: "object" } } }));

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM },
    ...history.map((m) => ({
      role: m.role,
      content: m.cards.length ? `${m.body}\n\n[Changes ready to preview: ${m.cards.map((c) => `${c.title} (${c.collection} ${c.id})`).join(", ")}]` : m.body,
    })),
    { role: "user", content: userText },
  ];

  const touched = new Map<string, { collection: string; id: string }>();
  let reply = "";
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "x-title": "weareheadless webmaster" },
      body: JSON.stringify({ model, messages: withCacheMarks(messages), tools, max_tokens: 8000, usage: { include: true } }),
    });
    const body = (await response.json()) as {
      choices?: { message: { content: string | null; tool_calls?: ToolCall[] } }[];
      usage?: { prompt_tokens: number; completion_tokens: number; cost?: number };
      error?: { message: string };
    };
    if (!response.ok || !body.choices?.[0]) throw new Error(`model: ${body.error?.message ?? response.status}`);
    if (body.usage) {
      await database
        .prepare("INSERT INTO model_usage (id, customer_id, purpose, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?1, ?2, 'webmaster', ?3, ?4, ?5, ?6, ?7)")
        .bind(crypto.randomUUID(), site.customer_id, model, body.usage.prompt_tokens, body.usage.completion_tokens, body.usage.cost ?? null, nowIso())
        .run();
    }
    const message = body.choices[0].message;
    messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
    if (!message.tool_calls?.length) {
      reply = message.content ?? "";
      break;
    }
    for (const call of message.tool_calls) {
      let text: string;
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        if (!WEBMASTER_TOOLS.has(call.function.name)) throw new Error(`${call.function.name} is not available to the webmaster`);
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
      } catch (error) {
        text = `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (text.length > MAX_TOOL_RESULT_CHARS) {
        text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut: ${text.length - MAX_TOOL_RESULT_CHARS} more characters were not shown]`;
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: text });
    }
  }
  if (!reply) reply = "I ran out of steps before finishing. Tell me which part to continue.";

  const cards = await Promise.all([...touched.values()].map((entry) => cardFor(site.id, jwk, entry.collection, entry.id)));
  await saveMessage(database, site.id, "assistant", reply, cards, "webmaster");
}
