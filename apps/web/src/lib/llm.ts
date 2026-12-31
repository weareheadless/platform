/**
 * One model call, over a chain of accounts tried in order.
 *
 * Every account is reached through the AI Gateway (one OpenAI-compatible endpoint) using the
 * Worker's `AI_GATEWAY_TOKEN` Secrets Store binding; the provider keys live in the gateway and
 * are never read here. When the binding or `AI_GATEWAY_URL` is absent the old per-provider path
 * is unchanged, so a rollout or rollback is only configuration. An account that has run out
 * (no balance, quota, rate limit, bad key, outage) passes the call to the next one; a request
 * that is itself wrong (400) fails at once, because every account would refuse it. Same rules
 * as editorial's chain (/SOCIAL/editorial/src/editorial/providers/llm.py).
 *
 * AI Gateway calls always stream (`stream: true`), so a long reasoning call is not cut at the
 * provider's non-streaming deadline, and the SSE stream is assembled back into one completion.
 */
import { secretSetting, setting } from "./env";

type Provider = { name: string; baseUrl: string; model: string };

/** Order of llm.env. Base URL and model id are properties of each gateway. */
export const PROVIDERS: Provider[] = [
  { name: "OPENCODE", baseUrl: "https://opencode.ai/inference/openai/v1", model: "deepseek-v4.1-flash" },
  { name: "OPEN_DESIGN", baseUrl: "https://amr-link.open-design.ai/v1", model: "deepseek-v4.1-flash" },
  { name: "COMMANDCODE", baseUrl: "https://api.commandcode.ai/provider/v1", model: "deepseek/deepseek-v4.1-flash" },
  { name: "OPENROUTER", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1-flash" },
];

/** Provider prefixes in AI Gateway model names. */
export const GATEWAY_PREFIX: Record<string, string> = {
  OPEN_DESIGN: "custom-open-design",
  OPENCODE: "custom-opencode-go",
  COMMANDCODE: "custom-commandcode",
  OPENKODO: "custom-openkodo",
  OPENROUTER: "openrouter",
};

// Two of the gateways sit behind Cloudflare and refuse non-browser agents with 1010.
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const GATEWAY_REQUEST_TIMEOUT_MS = "1800000";
// Even five slow accounts must leave time for evidence, authority and writeback in the 15-minute lease.
const SPECIALIST_TIMEOUT_MS = 120_000;

function reserveEligible(provider: string, status: number | undefined, reason: string) {
  if (provider !== "OPENCODE" && provider !== "COMMANDCODE") return false;
  if (status !== undefined && ![400, 402, 429].includes(status)) return false;
  const text = reason.toLowerCase().replace(/[_-]+/g, " ");
  if (/in flight budget exhausted|in flight requests settle/.test(text)) return false;
  return status === 402 ||
    /\b(insufficient (credits?|balance|quota|funds)|out of credits?|no credits? (left|remaining)|credit balance exhausted|balance is empty|credits? exhausted|exceeded your current quota|opencode go usage limit reached)\b/.test(text);
}

const EXHAUSTED_HINTS = [
  "insufficient balance", "insufficient_quota", "balance is empty", "out of credits", "quota", "free usage limit",
  "rate limit", "rate_limit", "too many requests", "credit", "billing", "model_not_in_plan", "model is unavailable",
  "does not exist", "unauthorized", "invalid api key",
];
const EXHAUSTED_STATUS = new Set([401, 402, 403, 404, 429]);

export function isExhausted(status: number, body: string): boolean {
  const text = body.toLowerCase();
  // Some accounts/models are text-only. Only treat a 400 as account-specific when the
  // response explicitly says it cannot handle the image/multimodal payload.
  const unsupportedImage = status === 400
    && /\b(image|vision|multimodal|content[- ]type)\b/.test(text)
    && /\b(unsupported|not supported|not enabled|does not support|cannot|can't|invalid|only accepts|must be)\b/.test(text);
  return unsupportedImage || EXHAUSTED_HINTS.some((hint) => text.includes(hint)) || EXHAUSTED_STATUS.has(status) || status >= 500;
}

export function gatewayModel(provider: Provider): string {
  return `${GATEWAY_PREFIX[provider.name] ?? provider.name.toLowerCase()}/${provider.model}`;
}

/**
 * The body one gateway receives.
 *
 * The model's own default reasoning is what every call uses: no `reasoning` or
 * `reasoning_effort` is sent, so the gateway lets the model think as much as it normally does.
 * Measured on OpenRouter with deepseek-v4.1-flash, the default thinks (174-362 reasoning tokens
 * on a one-sentence judgement) in about two seconds. Asking for the maximum is deliberately not
 * done: it spent 2,000-3,600 tokens thinking about the same sentence and, with a small
 * max_tokens, returned no answer at all. The ceiling on each call still has to leave room for
 * the thinking, because it comes out of max_tokens.
 */
export function requestBody(provider: Provider, body: Record<string, unknown>, gateway = true): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model: gateway ? gatewayModel(provider) : provider.model };
  if (provider.name === "OPENROUTER") out.usage = { include: true };
  if (gateway) out.stream = true;
  return out;
}

export class LlmUnavailable extends Error {}

export type Usage = {
  prompt_tokens: number;
  completion_tokens: number;
  cost?: number;
  /** How much of completion_tokens the model spent thinking (OpenRouter reports it). */
  completion_tokens_details?: { reasoning_tokens?: number };
};
export type Completion<M> = { message: M; usage: Usage | null; provider: string; model: string; /** Why the model stopped: "length" is a cut-off answer, not an empty one. */ finishReason?: string | null };

export type StreamEvent = {
  choices?: { delta?: Record<string, unknown>; message?: unknown; finish_reason?: string | null }[];
  usage?: Usage;
  error?: unknown;
};

/** Collect an OpenAI-style SSE stream into one completion body. */
export function assembleSse(chunks: string | Iterable<string>): { message: Record<string, unknown>; finishReason: string | null; usage: Usage | null } {
  const text = typeof chunks === "string" ? chunks : Array.from(chunks).join("");
  const content: string[] = [];
  const toolCalls = new Map<number, { id?: string; type?: string; function?: { name?: string; arguments?: string } }>();
  let message: Record<string, unknown> | null = null;
  let finishReason: string | null = null;
  let usage: Usage | null = null;
  let done = false;

  const consume = (event: string) => {
    const dataLines = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
    if (!dataLines.length) return;
    const payload = dataLines.filter(Boolean).join("\n");
    if (payload === "[DONE]") { done = true; return; }
    let parsed: StreamEvent;
    try { parsed = JSON.parse(payload) as StreamEvent; } catch { throw new Error("unreadable stream event"); }
    if (parsed && typeof parsed === "object" && "error" in parsed && parsed.error) throw new Error(String((parsed.error as { message?: string }).message ?? parsed.error));
    if (parsed.usage) usage = parsed.usage;
    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (delta) {
      if (typeof delta.content === "string") content.push(delta.content);
      if (typeof delta.role === "string") message = { ...(message ?? {}), role: delta.role };
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls as Record<string, unknown>[]) {
          const index = typeof raw.index === "number" ? raw.index : 0;
          const existing = toolCalls.get(index) ?? { function: { name: "", arguments: "" } };
          if (typeof raw.id === "string") existing.id = raw.id;
          if (typeof raw.type === "string") existing.type = raw.type;
          const fn = raw.function as { name?: string; arguments?: string } | undefined;
          if (fn) {
            existing.function = existing.function ?? { name: "", arguments: "" };
            if (typeof fn.name === "string") existing.function.name = (existing.function.name ?? "") + fn.name;
            if (typeof fn.arguments === "string") existing.function.arguments = (existing.function.arguments ?? "") + fn.arguments;
          }
          toolCalls.set(index, existing);
        }
      }
    }
    if (choice.message && typeof choice.message === "object") {
      const full = choice.message as Record<string, unknown>;
      message = { ...(message ?? {}), ...full };
      if (Array.isArray(full.tool_calls)) {
        (full.tool_calls as Record<string, unknown>[]).forEach((call, index) => {
          toolCalls.set(index, call as { id?: string; type?: string; function?: { name?: string; arguments?: string } });
        });
      }
      if (typeof full.content === "string") content.push(full.content);
    }
  };

  let buffer = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  while (!done && buffer.includes("\n\n")) {
    const index = buffer.indexOf("\n\n");
    const event = buffer.slice(0, index);
    buffer = buffer.slice(index + 2);
    consume(event);
  }
  if (!done && buffer.trim()) consume(buffer);
  if (!done && finishReason === null && !toolCalls.size) throw new Error("stream ended before completion");

  const base = (message ?? {}) as Record<string, unknown>;
  const assembled: Record<string, unknown> = {
    ...base,
    role: (base.role as string | undefined) ?? "assistant",
    content: content.length ? content.join("") : ((base.content as string | null | undefined) ?? ""),
  };
  if (toolCalls.size) assembled.tool_calls = [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  return { message: assembled, finishReason, usage };
}

/**
 * A chat session over the chain. It stays on the account that last answered, so a tool
 * loop doesn't retry a dead account on every round.
 */
export async function llmSession(mode?: "specialist") {
  const rawUrl = (await setting("AI_GATEWAY_URL"))?.trim() ?? "";
  const gatewayUrl = rawUrl.replace(/\/+$/, "");
  const gatewayToken = (await secretSetting("AI_GATEWAY_TOKEN"))?.trim() ?? "";
  const gateway = Boolean(gatewayUrl && gatewayToken);
  const available: (Provider & { key: string })[] = [];
  if (gateway) {
    for (const provider of PROVIDERS) {
      if (mode === "specialist" && provider.name === "OPENROUTER") {
        available.push({ name: "OPENKODO", model: "gpt-6.2-sol", baseUrl: "", key: "" });
      }
      const model = mode === "specialist"
        ? (provider.name === "OPENROUTER" ? "openai/gpt-6.2-sol" : "gpt-6.2-sol")
        : provider.model;
      available.push({ ...provider, model, key: "" });
    }
  } else {
    if (mode === "specialist") throw new LlmUnavailable("Specialists require AI Gateway");
    for (const provider of PROVIDERS) {
      const key = (await setting(provider.name))?.trim();
      if (key) available.push({ ...provider, key });
    }
  }
  if (!available.length) throw new LlmUnavailable("No model key is configured (AI_GATEWAY_TOKEN, OPEN_DESIGN, OPENCODE, COMMANDCODE, OPENROUTER)");
  let start = 0;

  return async function complete<M>(body: Record<string, unknown>): Promise<Completion<M>> {
    const reasons: string[] = [];
    let reserve = false;
    for (let index = mode === "specialist" ? 0 : start; index < available.length; index += 1) {
      const provider = available[index]!;
      if (provider.name === "OPENKODO" && !reserve) continue;
      let response: Response;
      let text: string;
      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "user-agent": USER_AGENT,
        };
        if (provider.name === "OPENCODE") {
          headers["x-opencode-session"] = `dashboard-${crypto.randomUUID().replace(/-/g, "")}`;
        }
        if (provider.name === "COMMANDCODE") {
          // CommandCode refuses a request without a session id (HTTP 400 session_id_required).
          headers["commandcode-session-id"] = `wah-${crypto.randomUUID().replace(/-/g, "")}`;
        }
        let url: string;
        if (gateway) {
          headers["cf-aig-authorization"] = `Bearer ${gatewayToken}`;
          headers["cf-aig-collect-log"] = "false";
          headers["cf-aig-request-timeout"] = mode ? String(SPECIALIST_TIMEOUT_MS) : GATEWAY_REQUEST_TIMEOUT_MS;
          url = `${gatewayUrl}/compat/chat/completions`;
        } else {
          headers.authorization = `Bearer ${provider.key}`;
          url = `${provider.baseUrl}/chat/completions`;
        }
        response = await fetch(url, {
          method: "POST",
          headers,
          ...(mode && { signal: AbortSignal.timeout(SPECIALIST_TIMEOUT_MS) }),
          body: JSON.stringify(requestBody(provider, body, gateway)),
        });
        text = await response.text();
      } catch (error) {
        reasons.push(`${provider.name}: ${mode ? "transport failure" : String(error)}`);
        continue;
      }
      if (!response.ok) {
        if (mode === "specialist") {
          reserve ||= reserveEligible(provider.name, response.status, text);
          reasons.push(`${provider.name}: ${response.status}`);
          continue;
        }
        if (isExhausted(response.status, text)) {
          reasons.push(`${provider.name}: ${response.status} ${text.slice(0, 160)}`);
          continue;
        }
        throw new Error(`${provider.name} refused the request: ${response.status} ${text.slice(0, 300)}`);
      }
      let choice: { message: M; finish_reason?: string | null };
      let usage: Usage | null;
      if (gateway) {
        try {
          const assembled = assembleSse(text);
          choice = { message: assembled.message as M, finish_reason: assembled.finishReason };
          usage = assembled.usage;
        } catch (error) {
          if (mode) reserve ||= reserveEligible(provider.name, undefined, String(error));
          reasons.push(`${provider.name}: ${mode ? "invalid response" : String(error)}`);
          continue;
        }
      } else {
        let parsed: { choices?: { message: M; finish_reason?: string | null }[]; usage?: Usage };
        try {
          parsed = JSON.parse(text) as { choices?: { message: M; finish_reason?: string | null }[]; usage?: Usage };
        } catch (error) {
          reasons.push(`${provider.name}: ${String(error)}`);
          continue;
        }
        if (!parsed.choices?.[0]) {
          reasons.push(`${provider.name}: no answer in the response`);
          continue;
        }
        choice = parsed.choices[0];
        usage = parsed.usage ?? null;
      }
      const reply = choice.message as { content?: unknown; tool_calls?: unknown; refusal?: unknown };
      if (mode === "specialist" && (choice.finish_reason !== "stop" || reply?.refusal || reply?.tool_calls ||
          typeof reply?.content !== "string" || !reply.content.trim())) {
        reasons.push(`${provider.name}: incomplete answer`);
        continue;
      }
      if (reasons.length && !mode) console.warn("[llm] fell through:", reasons.join(" | "));
      start = index;
      const shape = choice.message as { content?: string | null; tool_calls?: unknown[] };
      if (!shape.content && !shape.tool_calls?.length) console.warn(`[llm] empty answer from ${provider.name}: finish=${choice.finish_reason ?? "?"}`);
      return { message: choice.message, usage, provider: provider.name, model: provider.model, finishReason: choice.finish_reason ?? null };
    }
    throw new LlmUnavailable(`Every model account refused: ${reasons.join(" | ")}`);
  };
}
