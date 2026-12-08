import { describe, expect, it } from "vitest";

import { PROVIDERS, requestBody } from "../src/lib/llm";

const openrouter = PROVIDERS.find((provider) => provider.name === "OPENROUTER")!;
const commandcode = PROVIDERS.find((provider) => provider.name === "COMMANDCODE")!;

describe("what a model call asks the gateway for", () => {
  it("leaves the reasoning effort to the model's own default", () => {
    // No reasoning field at all: the gateway lets the model think as much as it normally does.
    // Asking for the maximum is deliberately not done — it spent thousands of tokens on a
    // sentence and, with a small ceiling, answered nothing.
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
    expect(body.model).toBe(openrouter.model);
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });
});
