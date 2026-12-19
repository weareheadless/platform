import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SandboxLine, SandboxStatus, sandboxText, shouldWake } from "@/components/sandbox-status";
import { readAgentTurn, readSandbox, wakeSandbox, type SiteAgent } from "@/lib/site-agent-api";

/* The line refreshes the page after a wake; the page itself is not this file's subject. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

/**
 * The owner's one line about her workspace.
 *
 * The field is newer than this chat, so the line is absent whenever the coordinator says nothing:
 * these tests hold both halves — the exact words when there is a state, and an empty page when
 * there is not, including a status route that fails or never answers in time.
 */
const agent: SiteAgent = { siteId: "site-1", baseUrl: "https://agent.test/v1/workspace", token: "tok", conversationId: 7 };

function status(route: (url: string) => Response | never): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    return route(url);
  });
  return calls;
}

const answered = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

afterEach(() => vi.unstubAllGlobals());

describe("the sandbox line", () => {
  it("says each state in the owner's words", () => {
    expect(sandboxText("absent")).toBe("Starts when you send a message");
    expect(sandboxText("starting")).toBe("Starting your workspace");
    expect(sandboxText("ready")).toBe("Ready");
    expect(sandboxText("working")).toBe("Working");
    expect(sandboxText("failed")).toBe("Could not start — try again");
  });

  it("draws a starting workspace as quiet text above the composer", () => {
    const html = renderToStaticMarkup(<SandboxStatus sandbox={{ state: "starting" }} wake={async () => undefined} />);
    expect(html).toContain("Starting your workspace");
    expect(html).toContain('data-sandbox="starting"');
    expect(html).not.toContain("<button");
  });

  it("draws a failed start as a button whose press retries through the client", async () => {
    const retry = vi.fn(async () => undefined);
    const html = renderToStaticMarkup(<SandboxLine state="failed" onRetry={retry} />);
    expect(html).toContain("Could not start — try again");
    expect(html).toContain("<button");
    // The handler the button carries is the retry, so pressing it calls the client once.
    const line = SandboxLine({ state: "failed", onRetry: retry }) as React.ReactElement<{ children: React.ReactElement<{ onClick: () => void }> }>;
    await line.props.children.props.onClick();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("starts only a stopped workspace, and leaves a failure to the owner", () => {
    expect(shouldWake(undefined)).toBe(true);
    expect(shouldWake(null)).toBe(true);
    expect(shouldWake("absent")).toBe(true);
    expect(shouldWake("starting")).toBe(false);
    expect(shouldWake("ready")).toBe(false);
    expect(shouldWake("working")).toBe(false);
    expect(shouldWake("failed")).toBe(false);
  });

  it("draws nothing when the body has no sandbox, or the coordinator says nothing at all", () => {
    const wake = async () => undefined;
    expect(renderToStaticMarkup(<SandboxStatus sandbox={null} wake={wake} />)).toBe("");
    expect(renderToStaticMarkup(<SandboxStatus sandbox={undefined} wake={wake} />)).toBe("");
    expect(renderToStaticMarkup(<SandboxStatus sandbox={{ state: "starting" }} wake={wake} />)).not.toBe("");
  });
});

describe("reading the sandbox beside a collected turn", () => {
  const conversation = { messages: [{ role: "assistant", text: "The header is updated." }], jobs: [{ id: 5, status: "done" }] };

  function route(extra: (url: string) => Response | never): (url: string) => Response | never {
    return (url) => {
      if (url.includes("/chat/conversations/")) return answered(conversation);
      if (url.endsWith("/working-copy")) return answered({ dirty: false, files: [], diff: "", patch: { css: null, html: [] } });
      return extra(url);
    };
  }

  it("attaches the sandbox the coordinator states", async () => {
    status(route(() => answered({ active_job: null, sandbox: { state: "ready" } })));
    const answer = await readAgentTurn(agent, 7, 5);
    expect(answer.reply).toBe("The header is updated.");
    expect(answer.sandbox).toEqual({ state: "ready" });
  });

  it("keeps its answer when the status route answers 500", async () => {
    status(route(() => new Response("upstream failed", { status: 500 })));
    const answer = await readAgentTurn(agent, 7, 5);
    expect(answer.reply).toBe("The header is updated.");
    expect(answer.sandbox).toBeNull();
  });

  it("keeps its answer when the status route times out", async () => {
    status(route(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }));
    const answer = await readAgentTurn(agent, 7, 5);
    expect(answer.reply).toBe("The header is updated.");
    expect(answer.sandbox).toBeNull();
  });

  it("keeps its answer when the body has no sandbox field", async () => {
    status(route(() => answered({ active_job: null })));
    const answer = await readAgentTurn(agent, 7, 5);
    expect(answer.reply).toBe("The header is updated.");
    expect(answer.sandbox).toBeNull();
  });
});

describe("reading the workspace on the page load", () => {
  it("asks nothing before the site has a conversation", async () => {
    const calls = status(() => answered({ sandbox: { state: "ready" } }));
    await expect(readSandbox({ ...agent, conversationId: null })).resolves.toBeNull();
    expect(calls).toEqual([]);
  });

  it("reads the state of the conversation the site already has", async () => {
    const calls = status(() => answered({ active_job: null, sandbox: { state: "absent" } }));
    await expect(readSandbox(agent)).resolves.toEqual({ state: "absent" });
    expect(calls).toEqual(["https://agent.test/v1/workspace/chat/status?conversation_id=7"]);
  });
});

describe("waking the workspace", () => {
  it("posts to /wake and swallows a route that does not exist yet", async () => {
    const calls = status(() => new Response("not found", { status: 404 }));
    await expect(wakeSandbox(agent)).resolves.toBeUndefined();
    expect(calls[0]).toBe("https://agent.test/v1/workspace/wake");
  });

  it("swallows a network failure as well", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(wakeSandbox(agent)).resolves.toBeUndefined();
  });
});
