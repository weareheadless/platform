import { afterEach, describe, expect, it, vi } from "vitest";

import { askSiteAgent, SiteAgentError, type SiteAgent } from "@/lib/site-agent-api";

const agent: SiteAgent = { siteId: "site-1", baseUrl: "https://agent.test/v1/workspace", token: "tok", conversationId: 7 };

type Call = { url: string; init?: RequestInit };

function stub(routes: (url: string) => unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = routes(url);
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("the site's own workspace", () => {
  it("continues the conversation it already had and returns the answer", async () => {
    const calls = stub((url) => {
      if (url.endsWith("/chat")) return { job_id: 4, conversation_id: 7 };
      if (url.includes("/chat/status")) return { active_job: null };
      return { messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "The header says Susi MacDonald." }], jobs: [{ status: "done" }] };
    });
    const answer = await askSiteAgent(agent, "what does the header say?", undefined, 1);
    expect(answer).toEqual({ reply: "The header says Susi MacDonald.", steps: [], conversationId: 7 });
    const sent = JSON.parse(String(calls[0]!.init!.body));
    expect(sent).toEqual({ message: "what does the header say?", conversation_id: 7 });
    expect(String(calls[0]!.init!.headers)).toBeTruthy();
  });

  it("shows the steps while it works, without repeating one", async () => {
    let polls = 0;
    const steps: string[] = [];
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 9 };
      if (url.includes("/chat/status")) {
        polls += 1;
        return polls < 3
          ? { active_job: { id: 1, status: "running", steps: [{ text: "syncing with GitHub" }, ...(polls > 1 ? [{ text: "reading the header" }] : [])] } }
          : { active_job: null };
      }
      return { messages: [{ role: "assistant", text: "Done." }], jobs: [{ status: "done" }] };
    });
    const answer = await askSiteAgent(agent, "go", (text) => steps.push(text), 1);
    expect(steps).toEqual(["syncing with GitHub", "reading the header"]);
    expect(answer.conversationId).toBe(9);
  });

  it("says why it stopped, so the owner can be told something true", async () => {
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 7 };
      if (url.includes("/chat/status")) return { active_job: null };
      return { messages: [], jobs: [{ status: "error", error: "clone missing at /srv/site" }] };
    });
    await expect(askSiteAgent(agent, "go", undefined, 1)).rejects.toBeInstanceOf(SiteAgentError);
    await expect(askSiteAgent(agent, "go", undefined, 1)).rejects.toThrow(/clone missing/);
  });

  it("refuses a message the workspace will not take", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 401 }));
    await expect(askSiteAgent(agent, "go", undefined, 1)).rejects.toThrow(/401/);
  });
});
