import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const envValues = new Map<string, string>();
const secrets = new Map<string, string>();

vi.mock("../src/lib/env", () => ({
  setting: vi.fn(async (name: string) => envValues.get(name)),
  secretSetting: vi.fn(async (name: string) => secrets.get(name)),
}));

import { PROVIDERS, assembleSse, llmSession, requestBody } from "../src/lib/llm";

const openrouter = PROVIDERS.find((provider) => provider.name === "OPENROUTER")!;
const commandcode = PROVIDERS.find((provider) => provider.name === "COMMANDCODE")!;

function sse(chunks: string[], opts: { done?: boolean; finish?: string | null } = {}): string {
  let out = "";
  for (const chunk of chunks) {
    out += `data: ${chunk}\n\n`;
  }
  if (opts.finish !== null) out += `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: opts.finish ?? "stop" }], usage: { prompt_tokens: 2, completion_tokens: 3 } })}\n\n`;
  if (opts.done !== false) out += "data: [DONE]\n\n";
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  envValues.clear();
  secrets.clear();
});

describe("what a model call asks the gateway for", () => {
  it("leaves the reasoning effort to the model's own default", () => {
    const body = requestBody(openrouter, { max_tokens: 8000, messages: [] });
    expect(body.reasoning).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
  });

  it("asks OpenRouter for the usage numbers, so the thinking is visible", () => {
    expect(requestBody(openrouter, { max_tokens: 100 }).usage).toEqual({ include: true });
    expect(requestBody(commandcode, { max_tokens: 100 }).usage).toBeUndefined();
  });

  it("keeps the rest of the body, including the ceiling the thinking comes out of", () => {
    const body = requestBody(openrouter, { max_tokens: 8000, temperature: 0, messages: [{ role: "user", content: "hi" }] });
    expect(body.max_tokens).toBe(8000);
    expect(body.temperature).toBe(0);
    expect(body.model).toBe("openrouter/deepseek/deepseek-v4.1-flash");
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("prefixes each provider's model and only the direct path keeps the bare model", () => {
    expect(requestBody(commandcode, {}).model).toBe("custom-commandcode/deepseek/deepseek-v4.1-flash");
    const direct = requestBody(openrouter, {}, false);
    expect(direct.model).toBe(openrouter.model);
    expect(direct.stream).toBeUndefined();
  });
});

describe("SSE assembly", () => {
  it("joins content chunks, keeps finish_reason and usage, and stops at [DONE]", () => {
    const raw = sse([
      JSON.stringify({ choices: [{ delta: { content: "one " } }] }),
      JSON.stringify({ choices: [{ delta: { content: "two" } }] }),
    ]);
    const result = assembleSse(raw + `data: ${JSON.stringify({ choices: [{ delta: { content: "ignored" } }] })}\n\n`);
    expect(result.message.content).toBe("one two");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ prompt_tokens: 2, completion_tokens: 3 });
  });

  it("assembles streamed tool calls by index", () => {
    const raw = sse([
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: "{\"p" } }] } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "ath\":\"a\"}" } }] } }] }),
    ]);
    const result = assembleSse(raw);
    expect(result.message.tool_calls).toEqual([
      { id: "call_1", type: "function", function: { name: "read", arguments: "{\"path\":\"a\"}" } },
    ]);
  });

  it("throws on a mid-stream error or a stream closed without a finish", () => {
    const errorEvent = sse([JSON.stringify({ choices: [{ delta: { content: "half" } }] })], { done: false, finish: null }) + `data: ${JSON.stringify({ error: { message: "upstream reset" } })}\n\n`;
    expect(() => assembleSse(errorEvent)).toThrow(/upstream reset/);
    const truncated = sse([JSON.stringify({ choices: [{ delta: { content: "half" } }] })], { done: false, finish: null });
    expect(() => assembleSse(truncated)).toThrow(/stream ended/);
  });
});

describe("llmSession through the AI Gateway", () => {
  it("keeps specialists on OpenAI through the gateway, including a single conditional reserve", async () => {
    envValues.set("OPENCODE", "direct");
    await expect(llmSession("specialist")).rejects.toThrow("require AI Gateway");
    envValues.set("AI_GATEWAY_URL", "https://gateway.test");
    secrets.set("AI_GATEWAY_TOKEN", "test");
    const models: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toBe("https://gateway.test/compat/chat/completions");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers).toMatchObject({ "cf-aig-collect-log": "false", "cf-aig-request-timeout": "120000" });
      models.push(JSON.parse(String(init.body)).model);
      if (models.length === 1) return new Response("model unsupported", { status: 400 });
      if (models.length === 2) return { text: async () => { throw Error("lost stream"); } };
      if (models.length === 3) return new Response("insufficient credits", { status: 400 });
      return new Response(sse([JSON.stringify({ choices: [{ delta: { content: "reply" } }] })],
        { finish: models.length === 4 ? "length" : "stop" }));
    });
    const complete = await llmSession("specialist");
    expect(await complete({})).toMatchObject({ provider: "OPENROUTER", message: { content: "reply" } });
    expect(models).toEqual(["custom-opencode-go/gpt-6.2-sol", "custom-open-design/gpt-6.2-sol",
      "custom-commandcode/gpt-6.2-sol", "custom-openkodo/gpt-6.2-sol", "openrouter/openai/gpt-6.2-sol"]);
  });

  it("does not use the reserve for rate limits or an unrelated wallet, or accept an incomplete answer", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test");
    secrets.set("AI_GATEWAY_TOKEN", "test");
    const mock = vi.fn().mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response("out of credits", { status: 402 }))
      .mockResolvedValueOnce(new Response("in_flight_budget_exhausted", { status: 402 }))
      .mockResolvedValueOnce(new Response(sse([JSON.stringify({ choices: [{ delta: { content: "partial" } }] })], { finish: null })));
    vi.stubGlobal("fetch", mock);
    const complete = await llmSession("specialist");
    await expect(complete({})).rejects.toThrow("Every model account refused");
    expect(mock).toHaveBeenCalledTimes(4);
  });

  it("uses one gateway token, streams, sets headers and falls through an exhausted account", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test/v1/acct/weareheadless");
    secrets.set("AI_GATEWAY_TOKEN", "gw-token-fake-0123456789");
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) return new Response("out of credits", { status: 402 });
      return new Response(
        sse([JSON.stringify({ choices: [{ delta: { content: "{\"ok\":true}" } }] })]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const complete = await llmSession();
    const result = await complete<{ content: string }>({ max_tokens: 100, messages: [{ role: "user", content: "hi" }] });

    expect(result.provider).toBe("OPEN_DESIGN");
    expect(result.message.content).toBe("{\"ok\":true}");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ prompt_tokens: 2, completion_tokens: 3 });
    expect(calls.map((c) => c.url)).toEqual([
      "https://gateway.test/v1/acct/weareheadless/compat/chat/completions",
      "https://gateway.test/v1/acct/weareheadless/compat/chat/completions",
    ]);
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("cf-aig-authorization")).toBe("Bearer gw-token-fake-0123456789");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("cf-aig-collect-log")).toBe("false");
    expect(headers.get("cf-aig-request-timeout")).toBe("1800000");
    expect(headers.get("user-agent")?.startsWith("Mozilla/5.0")).toBe(true);
    expect(headers.get("x-opencode-session")?.startsWith("dashboard-")).toBe(true);
    expect(new Headers(calls[1]!.init.headers).get("x-opencode-session")).toBeNull();
    const firstBody = JSON.parse(String(calls[0]!.init.body));
    expect(firstBody.model).toBe("custom-opencode-go/deepseek-v4.1-flash");
    expect(firstBody.stream).toBe(true);
    const secondBody = JSON.parse(String(calls[1]!.init.body));
    expect(secondBody.model).toBe("custom-open-design/deepseek-v4.1-flash");
  });

  it("opencode heads the gateway chain and answers the first call", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test/v1/acct/weareheadless");
    secrets.set("AI_GATEWAY_TOKEN", "gw-token-fake-0123456789");
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return new Response(sse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }));

    const complete = await llmSession();
    const result = await complete<{ content: string }>({ messages: [{ role: "user", content: "hi" }] });

    expect(result.provider).toBe("OPENCODE");
    expect(result.message.content).toBe("ok");
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe("custom-opencode-go/deepseek-v4.1-flash");
    expect(new Headers(calls[0]!.init.headers).get("x-opencode-session")?.startsWith("dashboard-")).toBe(true);
  });

  it("sends a fresh commandcode-session-id only to COMMANDCODE", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test/v1/acct/weareheadless");
    secrets.set("AI_GATEWAY_TOKEN", "gw-token-fake-0123456789");
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      if (calls.length <= 2) return new Response("out of credits", { status: 402 });
      return new Response(sse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }));

    const complete = await llmSession();
    await expect(complete({ messages: [] })).resolves.toMatchObject({ provider: "COMMANDCODE" });
    await expect(complete({ messages: [] })).resolves.toMatchObject({ provider: "COMMANDCODE" });

    expect(calls).toHaveLength(4);
    const headers = calls.map((call) => new Headers(call.init.headers));
    expect(headers[0]!.get("commandcode-session-id")).toBeNull();
    expect(headers[1]!.get("commandcode-session-id")).toBeNull();
    const ids = [headers[2]!.get("commandcode-session-id"), headers[3]!.get("commandcode-session-id")];
    expect(ids.every((id) => id !== null && /^wah-[0-9a-f]{32}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("keeps the direct provider-secret path when no gateway binding is present", async () => {
    envValues.set("OPENROUTER", "or-key-fake-0123456789");
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { status: 200 });
    }));

    const complete = await llmSession();
    const result = await complete<{ content: string }>({ messages: [] });

    expect(result.provider).toBe("OPENROUTER");
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("authorization")).toBe("Bearer or-key-fake-0123456789");
    expect(headers.get("cf-aig-authorization")).toBeNull();
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(body.stream).toBeUndefined();
  });

  it("falls through on an account-specific unsupported image 400, but not on an unrelated bad request", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test/v1/acct/weareheadless");
    secrets.set("AI_GATEWAY_TOKEN", "gw-token-fake-0123456789");
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init: RequestInit = {}) => {
      calls.push(String(init.body));
      if (calls.length === 1) return new Response('{"error":"vision image input is not supported"}', { status: 400 });
      return new Response(sse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]), { status: 200 });
    }));
    const complete = await llmSession();
    await expect(complete({ messages: [] })).resolves.toMatchObject({ provider: "OPEN_DESIGN" });
    expect(calls).toHaveLength(2);

    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"invalid request schema"}', { status: 400 })));
    const rejects = await llmSession();
    await expect(rejects({ messages: [] })).rejects.toThrow(/refused the request: 400/);
  });

  it("falls through to the next provider after a mid-stream error", async () => {
    envValues.set("AI_GATEWAY_URL", "https://gateway.test/v1/acct/weareheadless");
    secrets.set("AI_GATEWAY_TOKEN", "gw-token-fake-0123456789");
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init: RequestInit = {}) => {
      bodies.push(String(init.body));
      if (bodies.length === 1) {
        return new Response(
          sse([JSON.stringify({ choices: [{ delta: { content: "half" } }] })], { done: false, finish: null }) + `data: ${JSON.stringify({ error: { message: "reset" } })}\n\n`,
          { status: 200 },
        );
      }
      return new Response(sse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]), { status: 200 });
    }));

    const complete = await llmSession();
    const result = await complete<{ content: string }>({ messages: [] });
    expect(result.provider).toBe("OPEN_DESIGN");
    expect(result.message.content).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[1]!).model).toBe("custom-open-design/deepseek-v4.1-flash");
  });
});
