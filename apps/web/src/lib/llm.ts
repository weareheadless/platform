/**
 * One model call, over a chain of accounts tried in order.
 *
 * The keys are the three in /SOCIAL/configs/llm.env, in that file's order, stored as Worker
 * secrets with the same names (OPENCODE, COMMANDCODE, OPENROUTER). An account that has run
 * out (no balance, quota, rate limit, bad key, outage) passes the call to the next one; a
 * request that is itself wrong (400) fails at once, because every account would refuse it.
 * Same rules as editorial's chain (/SOCIAL/editorial/src/editorial/providers/llm.py).
 */
import { setting } from "./env";

type Provider = { name: string; baseUrl: string; model: string };

/** Order of llm.env. Base URL and model id are properties of each gateway. */
export const PROVIDERS: Provider[] = [
  { name: "OPENCODE", baseUrl: "https://opencode.ai/inference/openai/v1", model: "deepseek-v4.1-flash" },
  { name: "COMMANDCODE", baseUrl: "https://api.commandcode.ai/provider/v1", model: "deepseek/deepseek-v4.1-flash" },
  { name: "OPENROUTER", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1-flash" },
];

// Two of the gateways sit behind Cloudflare and refuse non-browser agents with 1010.
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const EXHAUSTED_HINTS = [
  "insufficient balance", "insufficient_quota", "balance is empty", "out of credits", "quota", "free usage limit",
  "rate limit", "rate_limit", "too many requests", "credit", "billing", "model_not_in_plan", "model is unavailable",
  "does not exist", "unauthorized", "invalid api key",
];
const EXHAUSTED_STATUS = new Set([401, 402, 403, 404, 429]);

export function isExhausted(status: number, body: string): boolean {
  const text = body.toLowerCase();
  return EXHAUSTED_HINTS.some((hint) => text.includes(hint)) || EXHAUSTED_STATUS.has(status) || status >= 500;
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
export function requestBody(provider: Provider, body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body, model: provider.model };
  if (provider.name === "OPENROUTER") out.usage = { include: true };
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

/**
 * A chat session over the chain. It stays on the account that last answered, so a tool
 * loop doesn't retry a dead account on every round.
 */
export async function llmSession() {
  const available: (Provider & { key: string })[] = [];
  for (const provider of PROVIDERS) {
    const key = (await setting(provider.name))?.trim();
    if (key) available.push({ ...provider, key });
  }
  if (!available.length) throw new LlmUnavailable("No model key is configured (OPENCODE, COMMANDCODE, OPENROUTER)");
  let start = 0;

  return async function complete<M>(body: Record<string, unknown>): Promise<Completion<M>> {
    const reasons: string[] = [];
    for (let index = start; index < available.length; index += 1) {
      const provider = available[index]!;
      let response: Response;
      try {
        response = await fetch(`${provider.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${provider.key}`, "content-type": "application/json", "user-agent": USER_AGENT },
          body: JSON.stringify(requestBody(provider, body)),
        });
      } catch (error) {
        reasons.push(`${provider.name}: ${String(error)}`);
        continue;
      }
      const text = await response.text();
      if (!response.ok) {
        if (isExhausted(response.status, text)) {
          reasons.push(`${provider.name}: ${response.status} ${text.slice(0, 160)}`);
          continue;
        }
        throw new Error(`${provider.name} refused the request: ${response.status} ${text.slice(0, 300)}`);
      }
      const parsed = JSON.parse(text) as { choices?: { message: M; finish_reason?: string | null }[]; usage?: Usage };
      if (!parsed.choices?.[0]) {
        reasons.push(`${provider.name}: no answer in the response`);
        continue;
      }
      if (reasons.length) console.warn("[llm] fell through:", reasons.join(" | "));
      start = index;
      const choice = parsed.choices[0];
      const shape = choice.message as { content?: string | null; tool_calls?: unknown[] };
      if (!shape.content && !shape.tool_calls?.length) console.warn(`[llm] empty answer from ${provider.name}: finish=${choice.finish_reason ?? "?"}`);
      return { message: choice.message, usage: parsed.usage ?? null, provider: provider.name, model: provider.model, finishReason: choice.finish_reason ?? null };
    }
    throw new LlmUnavailable(`Every model account refused: ${reasons.join(" | ")}`);
  };
}
