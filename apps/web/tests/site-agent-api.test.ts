import { afterEach, describe, expect, it, vi } from "vitest";

import { askSiteAgent, readReviewContent, SiteAgentError, type SiteAgent } from "@/lib/site-agent-api";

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
      if (url.endsWith("/working-copy")) return { dirty: false, files: [], diff: "", patch: { css: null, html: [] } };
      return { messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "The header says Susi MacDonald." }], jobs: [{ status: "done" }] };
    });
    const answer = await askSiteAgent(agent, "what does the header say?", undefined, { pollMs: 1 });
    expect(answer).toMatchObject({
      reply: "The header says Susi MacDonald.",
      steps: [],
      conversationId: 7,
      working: { dirty: false, files: [], diff: "", patch: { css: null, html: [] } },
      jobId: 4,
    });
    const sent = JSON.parse(String(calls[0]!.init!.body));
    expect(sent).toMatchObject({ message: "what does the header say?", conversation_id: 7 });
    // One id per attempt, so the workspace can answer a repeat with the same turn instead of running it again.
    expect(sent.request_id).toMatch(/^w-/);
    expect(String(calls[0]!.init!.headers)).toBeTruthy();
  });

  it("hands the workspace what the dashboard already knows", async () => {
    const calls = stub((url) => {
      if (url.endsWith("/chat")) return { job_id: 1, conversation_id: 7 };
      if (url.includes("/chat/status")) return { active_job: null };
      return { messages: [{ role: "assistant", text: "Done." }], jobs: [{ status: "done" }] };
    });
    await askSiteAgent(agent, "go", undefined, { pollMs: 1, context: "Traffic: 812 sessions, up 12%." });
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({
      message: "go",
      context: "Traffic: 812 sessions, up 12%.",
      conversation_id: 7,
    });
  });

  it("brings back what the turn left in the checkout, so the page can draw it", async () => {
    stub((url) => {
      if (url.endsWith("/chat")) return { job_id: 1, conversation_id: 7 };
      if (url.includes("/chat/status")) return { active_job: null };
      if (url.endsWith("/working-copy")) {
        return {
          dirty: true,
          files: ["src/components/Header.astro"],
          diff: "@@ -1 +1 @@",
          patch: { css: ".brand__tag { width: 0 !important; }", html: [] },
        };
      }
      return { messages: [{ role: "assistant", text: "Done." }], jobs: [{ status: "done" }] };
    });
    const answer = await askSiteAgent(agent, "go", undefined, { pollMs: 1 });
    expect(answer.working?.patch?.css).toContain(".brand__tag");
    expect(answer.working?.files).toEqual(["src/components/Header.astro"]);
  });

  it("shows the steps while it works, without repeating one", async () => {
    let polls = 0;
    const steps: string[] = [];
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 9, job_id: 1 };
      if (url.includes("/chat/status")) {
        polls += 1;
        return polls < 3
          ? { active_job: { id: 1, status: "running", steps: [{ text: "syncing with GitHub" }, ...(polls > 1 ? [{ text: "reading the header" }] : [])] } }
          : { active_job: null };
      }
      // The conversation's own row is what ends the wait; it must not end while the turn runs.
      return {
        messages: polls < 3 ? [] : [{ role: "assistant", text: "Done." }],
        jobs: [{ id: 1, status: polls < 3 ? "running" : "done" }],
      };
    });
    const answer = await askSiteAgent(agent, "go", (text) => steps.push(text), { pollMs: 1 });
    expect(steps).toEqual(["syncing with GitHub", "reading the header"]);
    expect(answer.conversationId).toBe(9);
  });

  it("never hands back another turn's answer, and says its own turn is still running", async () => {
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 7, job_id: 9 };
      if (url.includes("/chat/status")) return { active_job: null };
      // A newer turn sits on top and is done; this message's own job (9) is still running.
      return {
        messages: [{ role: "assistant", text: "The header is wider now." }],
        jobs: [{ id: 8, status: "done" }, { id: 9, status: "running" }],
      };
    });
    /* Out of the sending request's room is not a failure to hand back: the turn is still running in
       the workspace, and a collecting job reads its own job 9 back later. The other turn's answer
       is never offered as this one's. */
    const answer = await askSiteAgent(agent, "go", undefined, { pollMs: 1, turnMs: 20 });
    expect(answer.unsettled).toBe(true);
    expect(answer.reply).toBe("");
    expect(answer.jobId).toBe(9);
  });

  it("reports where the turn's time went, and nothing it did not record", async () => {
    const timings = { accepted_at: 1_000, queue_start_at: 1_400, "turn.opencode_start": 12, "turn.final_answer": 5_400 };
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 7, job_id: 4 };
      if (url.includes("/chat/status")) return { active_job: null };
      if (url.endsWith("/working-copy")) return { dirty: false, files: [], diff: "", patch: null };
      return { messages: [{ role: "assistant", text: "Done." }], jobs: [{ id: 4, status: "done", timings }] };
    });
    const answer = await askSiteAgent(agent, "go", undefined, { pollMs: 1 });
    expect(answer.timings).toEqual(timings);
    expect(answer.jobId).toBe(4);
  });

  it("says why it stopped, so the owner can be told something true", async () => {
    stub((url) => {
      if (url.endsWith("/chat")) return { conversation_id: 7 };
      if (url.includes("/chat/status")) return { active_job: null };
      return { messages: [], jobs: [{ status: "error", error: "clone missing at /srv/site" }] };
    });
    await expect(askSiteAgent(agent, "go", undefined, { pollMs: 1 })).rejects.toBeInstanceOf(SiteAgentError);
    await expect(askSiteAgent(agent, "go", undefined, { pollMs: 1 })).rejects.toThrow(/clone missing/);
  });

  it("refuses a message the workspace will not take", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 401 }));
    await expect(askSiteAgent(agent, "go", undefined, { pollMs: 1 })).rejects.toThrow(/401/);
  });
});

/**
 * What content a revision already has, asked before anything is frozen.
 *
 * A freeze is a read of the whole live site, so the caller asks this first. The two 404s are the
 * runtime's "nothing to show" answers and mean one thing here: there is no content for this
 * identity, so the next step is the same one.
 */
describe("the content a revision has", () => {
  function answer(status: number, body: unknown): { calls: string[] } {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
    return { calls };
  }

  it("reads the digest and size the workspace reports, with this tenant's own credential", async () => {
    const calls: string[] = [];
    let authorised: string | null = null;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(url);
      authorised = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ identity: "rev-abc123", digest: "a".repeat(64), bytes: 4_096, prepared_at: "2026-12-13T00:00:00Z" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await expect(readReviewContent(agent, "rev-abc123")).resolves.toEqual({ digest: "a".repeat(64), bytes: 4_096 });
    expect(calls).toEqual(["https://agent.test/v1/workspace/revision/rev-abc123/review-content"]);
    expect(authorised).toBe("Bearer tok");
  });

  it("is nothing for either 404, because both mean there is no content to freeze against", async () => {
    for (const said of ["this revision has no review content yet", "that revision is not prepared, so it has no review content"]) {
      answer(404, { error: said });
      await expect(readReviewContent(agent, "rev-abc123")).resolves.toBeNull();
    }
  });

  it("throws one sentence for any other refusal, rather than mistaking it for missing content", async () => {
    answer(500, { error: "no room for this revision" });
    await expect(readReviewContent(agent, "rev-abc123")).rejects.toBeInstanceOf(SiteAgentError);
    await expect(readReviewContent(agent, "rev-abc123")).rejects.toThrow(
      "the workspace could not say what content revision rev-abc123 has (500)",
    );
  });
});
