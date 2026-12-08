/**
 * Let a model read a site before it decides anything about it.
 *
 * The autopilot's judgement is only as good as what it has seen, so it is given the site's own
 * read tools — the same MCP surface the webmaster uses to look at pages, blocks, menus,
 * settings, collections, media and revisions — and nothing that writes. It reads what it needs
 * and answers.
 *
 * This is deliberately not a keyword check on the answer: a model that has read the page can
 * tell whether the page already says something, and code that guesses from the words cannot.
 */
import type { D1Database } from "./d1";
import { llmSession } from "./llm";
import { siteMcpToken, type SiteRow } from "./sites";
import { mcp } from "./webmaster";

/** Every tool the reader may call. Read-only, by construction: a write is not in this set. */
export const READ_TOOLS = new Set([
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

/** A tool result longer than this is cut, and the cut is stated where the model reads it. */
const MAX_RESULT_CHARS = 24_000;
const SITE_CALL_MS = 20_000;

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Message = { role: string; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string };

export type SiteRead = {
  text: string;
  model: string;
  provider: string;
  calls: string[];
  evidence: string;
  /** What the reading cost, so the log can say how much of it was thinking. */
  usage: { completion: number; reasoning: number };
};

function toolSpecs(listed: { tools?: { name: string; description?: string; inputSchema?: unknown }[] }): unknown[] {
  return (listed.tools ?? [])
    .filter((tool) => READ_TOOLS.has(tool.name))
    .map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description ?? "", parameters: tool.inputSchema ?? { type: "object" } },
    }));
}

/**
 * Run the model over the site's read tools until it answers, and return that answer.
 *
 * The tool calls of one round run together, as the model asked for them; a result that fails
 * is handed back as the error text, because a model that cannot see a page should say so
 * rather than assume.
 */
export async function readSiteWithTools(
  database: D1Database,
  site: SiteRow,
  messages: Message[],
  // The model reasons at its own default; maxTokens is the ceiling for the thinking and the
  // answer together, so it is set for both.
  options: { maxRounds?: number; maxTokens?: number } = {},
): Promise<SiteRead> {
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("this site has no webmaster token, so it cannot be read");
  const listed = (await mcp(site.url, token, "tools/list", {})) as { tools?: { name: string; description?: string; inputSchema?: unknown }[] };
  const tools = toolSpecs(listed);
  const complete = await llmSession();
  const maxRounds = options.maxRounds ?? 4;
  const calls: string[] = [];
  /** Everything the site actually said, kept so a claim can be checked against the words it cites. */
  const evidence: string[] = [];
  const thread: Message[] = [...messages];
  const usage = { completion: 0, reasoning: 0 };
  const count = (answer: { usage: { completion_tokens: number; completion_tokens_details?: { reasoning_tokens?: number } } | null }) => {
    usage.completion += answer.usage?.completion_tokens ?? 0;
    usage.reasoning += answer.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  };

  for (let round = 0; round < maxRounds; round += 1) {
    const answer = await complete<{ content: string | null; tool_calls?: ToolCall[] }>({
      messages: thread,
      tools,
      temperature: 0,
      max_tokens: options.maxTokens ?? 8000,
    });
    count(answer);
    const message = answer.message;
    thread.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
    console.log(`[reader] ${site.id} round ${round + 1}: ${message.tool_calls?.map((call) => call.function.name).join(", ") || "answer"} (${answer.usage?.completion_tokens ?? "?"} tokens, ${answer.usage?.completion_tokens_details?.reasoning_tokens ?? 0} thinking)`);
    if (!message.tool_calls?.length) {
      return { text: message.content ?? "", model: answer.model, provider: answer.provider, calls, evidence: evidence.join("\n\n"), usage };
    }
    const results = await Promise.all(
      message.tool_calls.map(async (call) => {
        calls.push(call.function.name);
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          return `Error: the arguments for ${call.function.name} were cut off before they were complete.`;
        }
        try {
          const result = (await mcp(site.url, token, "tools/call", { name: call.function.name, arguments: args })) as {
            content?: { text?: string }[];
            isError?: boolean;
          };
          const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
          if (result.isError) return `Error: ${text.slice(0, 1000)}`;
          return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n\n[cut at ${MAX_RESULT_CHARS} characters]` : text;
        } catch (error) {
          return `Error: ${error instanceof Error ? error.message : String(error)}`;
        }
      }),
    );
    message.tool_calls.forEach((call, index) => {
      const result = results[index] ?? "";
      if (!result.startsWith("Error: ")) evidence.push(result);
      thread.push({ role: "tool", tool_call_id: call.id, content: result });
    });
  }
  // Out of rounds: ask for the decision with what has been read, rather than lose the turn.
  //
  // The ceiling has to leave room for the thinking, and this thread is the longest one in the
  // product: the model's reasoning comes out of max_tokens, so an 8k ceiling on a thread this
  // big returns no answer at all (measured on the real site: "still being read after 4 rounds"
  // was an empty answer, not a model that wanted more pages). If even the larger ceiling gives
  // nothing, the evidence alone is asked once more — the verdict needs the words the site said,
  // not the transcript of how they were fetched.
  const ceiling = Math.max(32_000, options.maxTokens ?? 0);
  const forced = await complete<{ content: string | null }>({
    messages: [...thread, { role: "user", content: "Stop reading. Decide now with what you have seen, and answer as JSON only." }],
    temperature: 0,
    max_tokens: ceiling,
  });
  count(forced);
  if (!forced.message.content?.trim()) console.warn(`[reader] ${site.id} forced answer empty: finish=${forced.finishReason ?? "?"} usage=${JSON.stringify(forced.usage)}`);
  if (forced.message.content?.trim()) {
    return { text: forced.message.content, model: forced.model, provider: forced.provider, calls, evidence: evidence.join("\n\n"), usage };
  }
  const compact = await complete<{ content: string | null }>({
    messages: [
      ...messages.filter((message) => message.role === "system"),
      {
        role: "user",
        content: `The site answered with this, and nothing else is available:\n\n${evidence.join("\n\n").slice(0, 12_000)}\n\nAnswer now, as JSON only, in the form the system message asks for. Use only these words.`,
      },
    ],
    temperature: 0,
    max_tokens: ceiling,
  });
  count(compact);
  if (!compact.message.content?.trim()) throw new Error(`the site was still being read after ${maxRounds} rounds, and no answer came back`);
  return { text: compact.message.content, model: compact.model, provider: compact.provider, calls, evidence: evidence.join("\n\n"), usage };
}
