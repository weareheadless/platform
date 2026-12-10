/**
 * The site's own workspace, reached over the site-agent API.
 *
 * The owner's chat used to be one thing: a worker-side loop with a fixed list of verbs, so every
 * new thing the assistant could do was a new tool, and the assistant could not do anything the
 * list did not name. The site-agent API already runs a workspace per site — the repository
 * checked out, a shell, git, the build, a browser, and a model working the way a person does.
 *
 * So a site with a row here has its chat answered there, and this file is the whole bridge: post
 * the message, follow the job's steps while it runs, read the answer. The conversation id is kept
 * so the next message continues the same thread rather than starting a new one.
 *
 * A failure is never raw: the owner gets a sentence they can act on, and the detail goes to the
 * log. The API's own words are written for whoever reads them, not for her.
 */
import type { D1Database } from "./d1";

export type SiteAgent = {
  siteId: string;
  baseUrl: string;
  token: string;
  conversationId: number | null;
};

type Row = {
  site_id: string;
  base_url: string;
  token: string;
  conversation_id: number | null;
};

const fromRow = (row: Row): SiteAgent => ({
  siteId: row.site_id,
  baseUrl: row.base_url.replace(/\/+$/, ""),
  token: row.token,
  conversationId: row.conversation_id,
});

export async function readSiteAgent(database: D1Database, siteId: string): Promise<SiteAgent | null> {
  const row = await database
    .prepare("SELECT site_id, base_url, token, conversation_id FROM site_agents WHERE site_id = ?1")
    .bind(siteId)
    .first<Row>();
  return row ? fromRow(row) : null;
}

export async function saveSiteAgent(
  database: D1Database,
  agent: { siteId: string; baseUrl: string; token: string; conversationId?: number | null },
): Promise<void> {
  const now = new Date().toISOString();
  await database
    .prepare(
      `INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(site_id) DO UPDATE SET
         base_url = excluded.base_url,
         token = excluded.token,
         conversation_id = COALESCE(excluded.conversation_id, site_agents.conversation_id),
         updated_at = excluded.updated_at`,
    )
    .bind(agent.siteId, agent.baseUrl.replace(/\/+$/, ""), agent.token, agent.conversationId ?? null, now)
    .run();
}

export async function forgetSiteAgent(database: D1Database, siteId: string): Promise<void> {
  await database.prepare("DELETE FROM site_agents WHERE site_id = ?1").bind(siteId).run();
}

/** The API's job view: what it has done so far, in the words it shows its own owner. */
type JobStatus = {
  active_job: { id: number; status: string; steps?: { text: string }[] } | null;
};

type Conversation = {
  messages: { role: string; text: string | null }[];
  jobs: { status: string; error?: string | null; result?: { reply?: string } | null; steps?: { text: string }[] }[];
};

const ENQUEUE_MS = 30_000;
const POLL_MS = 3_000;
/** A workspace turn reads the repo and runs a build toolchain; ten minutes is the job's own room. */
const TURN_MS = 10 * 60_000;

/** One message into the site's workspace, and the answer out of it. */
export type AgentAnswer = { reply: string; steps: string[]; conversationId: number };

export class SiteAgentError extends Error {}

async function call(url: string, token: string, init: { method?: string; body?: unknown; timeout: number }): Promise<Response> {
  return fetch(url, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(init.timeout),
  });
}

export async function askSiteAgent(
  agent: SiteAgent,
  message: string,
  onStep?: (text: string) => void,
  /** The poll gap, so a test does not wait out a real one. */
  pollMs: number = POLL_MS,
): Promise<AgentAnswer> {
  const base = `${agent.baseUrl}/chat`;
  const asked = await call(base, agent.token, {
    method: "POST",
    body: { message: message.slice(0, 4000), ...(agent.conversationId ? { conversation_id: agent.conversationId } : {}) },
    timeout: ENQUEUE_MS,
  });
  if (!asked.ok) throw new SiteAgentError(`the workspace would not take the message (${asked.status})`);
  const queued = (await asked.json().catch(() => ({}))) as { conversation_id?: number };
  const conversationId = Number(queued.conversation_id);
  if (!Number.isFinite(conversationId) || !conversationId) throw new SiteAgentError("the workspace did not open a conversation");

  const deadline = Date.now() + TURN_MS;
  let seen = 0;
  let steps: string[] = [];
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await call(`${base}/status?conversation_id=${conversationId}`, agent.token, { timeout: 15_000 }).catch(() => null);
    if (!status?.ok) continue;
    const view = (await status.json().catch(() => ({}))) as JobStatus;
    const running = view.active_job;
    if (running?.steps && running.steps.length > seen) {
      steps = running.steps.map((step) => step.text);
      for (const text of steps.slice(seen)) onStep?.(text);
      seen = steps.length;
    }
    if (!running) break;
  }

  const read = await call(`${base}/conversations/${conversationId}`, agent.token, { timeout: 20_000 });
  if (!read.ok) throw new SiteAgentError(`the workspace could not be read (${read.status})`);
  const conversation = (await read.json().catch(() => null)) as Conversation | null;
  if (!conversation) throw new SiteAgentError("the workspace answered with nothing readable");
  const job = conversation.jobs?.[0];
  if (job?.status === "error") {
    // The API says why in its own words; they are kept for the log, not shown to the owner.
    throw new SiteAgentError(job.error ? `the workspace stopped: ${job.error.slice(0, 300)}` : "the workspace stopped before finishing");
  }
  const reply = [...conversation.messages].reverse().find((entry) => entry.role === "assistant" && entry.text?.trim())?.text?.trim();
  if (!reply) throw new SiteAgentError("the workspace finished without an answer");
  return { reply, steps, conversationId };
}
