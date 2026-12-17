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
import { openSecretValue, sealSecretValue } from "./sealed-secrets";
import type { JobTimings } from "./workspace-timings";

export type SiteAgent = {
  siteId: string;
  /** The coordinator workspace handle; defaults to the site id for a new row. */
  workspaceId?: string;
  baseUrl: string;
  token: string;
  conversationId: number | null;
};

type Row = {
  site_id: string;
  workspace_id: string | null;
  base_url: string;
  token: string | null;
  token_sealed: string | null;
  conversation_id: number | null;
};

/**
 * The bearer plaintext from either its sealed column or a legacy plaintext row awaiting reseal.
 * A sealed value that cannot be opened is absent, never silently replaced by plaintext.
 */
export async function resolveAgentToken(sealed: string | null, plaintext: string | null): Promise<string | null> {
  if (sealed) {
    try {
      return await openSecretValue(sealed);
    } catch {
      return null;
    }
  }
  return plaintext && plaintext.trim() ? plaintext : null;
}

export async function readSiteAgent(database: D1Database, siteId: string): Promise<SiteAgent | null> {
  const row = await database
    .prepare("SELECT site_id, workspace_id, base_url, token, token_sealed, conversation_id FROM site_agents WHERE site_id = ?1")
    .bind(siteId)
    .first<Row>();
  if (!row) return null;
  const token = await resolveAgentToken(row.token_sealed, row.token);
  if (!token) return null;
  return {
    siteId: row.site_id,
    workspaceId: row.workspace_id?.trim() || row.site_id,
    baseUrl: row.base_url.replace(/\/+$/, ""),
    token,
    conversationId: row.conversation_id,
  };
}

export async function saveSiteAgent(
  database: D1Database,
  agent: { siteId: string; workspaceId?: string | null; baseUrl: string; token: string; conversationId?: number | null },
): Promise<void> {
  const now = new Date().toISOString();
  const sealed = await sealSecretValue(agent.token);
  const workspaceId = typeof agent.workspaceId === "string" && agent.workspaceId.trim() ? agent.workspaceId.trim() : null;
  await database
    .prepare(
      `INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at)
       VALUES (?1, COALESCE(?6, ?1), ?2, NULL, ?3, ?4, ?5, ?5)
       ON CONFLICT(site_id) DO UPDATE SET
         workspace_id = COALESCE(?7, site_agents.workspace_id),
         base_url = excluded.base_url,
         token = NULL,
         token_sealed = excluded.token_sealed,
         conversation_id = COALESCE(excluded.conversation_id, site_agents.conversation_id),
         updated_at = excluded.updated_at`,
    )
    .bind(agent.siteId, agent.baseUrl.replace(/\/+$/, ""), sealed, agent.conversationId ?? null, now, workspaceId, workspaceId)
    .run();
}

export async function forgetSiteAgent(database: D1Database, siteId: string): Promise<void> {
  await database.prepare("DELETE FROM site_agents WHERE site_id = ?1").bind(siteId).run();
}

/** The API's job view: what it has done so far, in the words it shows its own owner. */
type JobStatus = {
  active_job: { id: number; status: string; steps?: { text: string }[]; timings?: JobTimings } | null;
};

type Conversation = {
  messages: { role: string; text: string | null }[];
  jobs: {
    id?: number;
    status: string;
    error?: string | null;
    result?: { reply?: string } | null;
    steps?: { text: string }[];
    timings?: JobTimings;
  }[];
};

/**
 * One id per attempt, so a retry is the same turn rather than a second one.
 *
 * A turn is submitted once and the request that submitted it can fail on the way back — the
 * platform stores the id on the job and answers a repeat with that job instead of running the
 * message again. A new attempt means the owner sent the message again, so a new id.
 */
function requestId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ? `w-${random}` : `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const ENQUEUE_MS = 30_000;
const POLL_MS = 3_000;
/** How long one request waits inside the turn before handing the rest to a collecting job. The
 *  turn's own room is the workspace's, not this one's: see `readAgentTurn`. */
const TURN_MS = 3 * 60_000;

/**
 * What the turn left in the checkout: the diff, the revision prepared from it, and the patch that
 * approximates it on the live page.
 *
 * The turn edits a repository; the owner looks at a page built from that repository. The revision
 * is that build — the site's own source, served by the site's own runtime — and it is what the
 * frame draws. The patch is the older approximation, kept and labelled for the case where no
 * revision can be prepared. Without either, the frame had nothing to draw and kept showing the
 * live site next to an answer that said the change was done - the owner's "she says this, but the
 * preview hasn't changed".
 */
export type WorkingCopy = {
  dirty: boolean;
  files: string[];
  diff: string;
  patch: { css?: string | null; html?: { find: string; replace: string }[] } | null;
  /** The real revision of the site's source, when one was prepared or is being prepared, in the
   *  workspace's own shape: `lib/preview-revision.ts` normalises it into `PreviewRevision`. */
  revision?: unknown;
  /** Whether what is on offer here is only an approximation. Never publish-ready. */
  approximation?: boolean;
  verified?: boolean;
  publishReady?: boolean;
};

/**
 * The sandbox's own condition, as the coordinator states it: whether the site's workspace is
 * stopped, coming up, ready, busy or broken. Deliberately small — no instance type, no cost — so
 * the owner gets one sentence and nothing to administer.
 */
export type SandboxState = {
  state: "absent" | "starting" | "ready" | "working" | "failed";
  startedAt?: string | null;
  lastUsedAt?: string | null;
  warm?: string | null;
  coldStartMs?: number | null;
  activeJobId?: number | null;
  error?: string | null;
};

/** One message into the site's workspace, and the answer out of it. */export type AgentAnswer = {
  reply: string;
  steps: string[];
  conversationId: number;
  working: WorkingCopy | null;
  /** The turn's own row, so a later read can name this job rather than the newest one. */
  jobId: number | null;
  /** Where the turn's time went, as the workspace recorded it: no mark, no phase. */
  timings: JobTimings | null;
  /** Still running when this request's room ran out. The answer is read back by `readAgentTurn`. */
  unsettled?: boolean;
  /** The workspace's own sentence for a job that failed, when it failed. */
  error?: string | null;
  /** How the workspace itself is doing, when the coordinator states it. Missing is not a fault:
   *  the chat is older than the field and renders no line without it. */
  sandbox?: SandboxState | null;
};

/**
 * The files one prepared revision changed, so a release can commit exactly what was reviewed.
 *
 * The revision is a snapshot on the workspace's own host; committing it is the dashboard's GitHub
 * integration, which is where the repository credential lives. This carries the diff — the
 * modified file's content, a deletion marked as one, the mode to write it with — and nothing of
 * the site that did not change.
 */
export type RevisionFile = {
  path: string;
  change: string;
  content?: string;
  encoding?: "utf-8" | "base64";
  mode?: string;
  deleted?: boolean;
};

export type RevisionTree = { identity: string; baseCommit: string; tree?: string | null; files: RevisionFile[] };

export async function readRevisionFiles(agent: SiteAgent, identity: string): Promise<RevisionTree> {
  const answered = await call(`${agent.baseUrl}/revision/${encodeURIComponent(identity)}/files`, agent.token, {
    timeout: 30_000,
  });
  if (!answered.ok) {
    const said = (await answered.json().catch(() => ({}))) as { error?: string };
    throw new SiteAgentError(said.error || `the workspace would not hand over revision ${identity} (${answered.status})`);
  }
  const body = (await answered.json()) as {
    identity?: string;
    base_commit?: string;
    tree?: string;
    source_tree?: string;
    files?: RevisionFile[];
  };
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  return {
    identity: String(body.identity ?? identity),
    baseCommit: String(body.base_commit ?? ""),
    tree: text(body.tree ?? body.source_tree),
    files: Array.isArray(body.files) ? body.files : [],
  };
}

/**
 * What content one prepared revision has, without freezing any: whether the workspace holds a
 * snapshot for it at all, and what that snapshot hashes to.
 *
 * The runtime answers 404 for both of its "nothing to show" cases — a revision it prepared but has
 * no content for yet, and an identity it does not know because it is still being prepared. They are
 * one answer here on purpose: nothing is frozen for this identity, so the caller's next step is the
 * same one. Any other refusal is an answer that cannot be read, and is thrown in one sentence
 * rather than mistaken for a missing freeze (which would rebuild a review that already exists).
 */
/** The native Wix preview the workspace prepared for one immutable code revision. */
export type WixPreview = { url: string; previewId: string };

const WIX_PREVIEW_MS = 240_000;

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Ask the workspace's runtime to prepare the native Wix preview for one prepared revision.
 *
 * The runtime runs `wix preview` in the pinned checkout (Local code, not the default branch) and
 * answers with the shareable preview URL and its preview id. Non-2xx answers carry an `error`
 * sentence, which is surfaced as a readable failure rather than a URL to show.
 */
export async function requestWixPreview(agent: SiteAgent, identity: string): Promise<WixPreview> {
  const answered = await call(`${agent.baseUrl}/revision/${encodeURIComponent(identity)}/wix-preview`, agent.token, {
    method: "POST",
    timeout: WIX_PREVIEW_MS,
  });
  if (!answered.ok) {
    const body = (await answered.json().catch(() => null)) as { error?: unknown } | null;
    const said = typeof body?.error === "string" && body.error.trim() ? body.error.trim().slice(0, 300) : "";
    throw new SiteAgentError(
      said ? `The native Wix preview could not be prepared: ${said}` : `The native Wix preview could not be prepared (${answered.status}).`,
    );
  }
  const body = (await answered.json().catch(() => null)) as { url?: unknown; previewId?: unknown } | null;
  const url = httpsUrl(body?.url);
  const previewId = typeof body?.previewId === "string" && body.previewId.trim() ? body.previewId.trim() : null;
  if (!url) throw new SiteAgentError("The workspace did not return a valid https native Wix preview URL for this revision.");
  if (!previewId) throw new SiteAgentError("The workspace did not return a native Wix preview id for this revision.");
  return { url, previewId };
}

export async function readReviewContent(
  agent: SiteAgent,
  identity: string,
): Promise<{ digest: string | null; bytes: number } | null> {
  const answered = await call(`${agent.baseUrl}/revision/${encodeURIComponent(identity)}/review-content`, agent.token, {
    timeout: 20_000,
  });
  if (answered.status === 404) return null;
  if (!answered.ok) {
    throw new SiteAgentError(`the workspace could not say what content revision ${identity} has (${answered.status})`);
  }
  const body = (await answered.json().catch(() => null)) as { digest?: unknown; bytes?: unknown } | null;
  const digest = typeof body?.digest === "string" && body.digest ? body.digest : null;
  const bytes = Number(body?.bytes);
  return { digest, bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0 };
}

export class SiteAgentError extends Error {}

/** One call to the site's workspace, with the runtime's own bearer credential: the shape every
 *  route here uses, shared by the routes that live beside this file (review content). */
export async function workspaceCall(
  url: string,
  token: string,
  init: { method?: string; body?: unknown; timeout: number },
): Promise<Response> {
  return call(url, token, init);
}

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
  /** The poll gap, so a test does not wait out a real one; the context handed to the turn; the
      turn's own room, for the same reason. */
  options: { pollMs?: number; context?: string; turnMs?: number } = {},
): Promise<AgentAnswer> {
  const pollMs = options.pollMs ?? POLL_MS;
  /* The workspace has the repository and nothing else: the business, the search board and the
     traffic live in this database. They travel with the message, so the turn starts from what the
     owner's dashboard already knows instead of re-deriving it from the code. */
  const context = options.context?.slice(0, 24_000) ?? "";
  const base = `${agent.baseUrl}/chat`;
  const asked = await call(base, agent.token, {
    method: "POST",
    body: {
      message: message.slice(0, 4000),
      request_id: requestId(),
      ...(context ? { context } : {}),
      ...(agent.conversationId ? { conversation_id: agent.conversationId } : {}),
    },
    timeout: ENQUEUE_MS,
  });
  if (!asked.ok) throw new SiteAgentError(`the workspace would not take the message (${asked.status})`);
  const queued = (await asked.json().catch(() => ({}))) as { conversation_id?: number; job_id?: number };
  const conversationId = Number(queued.conversation_id);
  if (!Number.isFinite(conversationId) || !conversationId) throw new SiteAgentError("the workspace did not open a conversation");
  // The job this message became. Older workspaces do not say, so it stays unknown rather than
  // guessed: a job read back by position could be another turn's.
  const askedJob = Number(queued.job_id);
  const jobId = Number.isFinite(askedJob) && askedJob ? askedJob : null;

  const deadline = Date.now() + (options.turnMs ?? TURN_MS);
  let seen = 0;
  let steps: string[] = [];
  let conversation: Conversation | null = null;
  /* This turn's own row, not whatever happens to be newest: a retried request or a second tab can
     leave a different job on top, and its answer or failure is not this message's. */
  const ownJob = (view: Conversation): Conversation["jobs"][number] | undefined =>
    (jobId !== null ? view.jobs?.find((entry) => entry.id === jobId) : undefined) ?? view.jobs?.[0];
  const settled = (status?: string) => status === "done" || status === "error";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    /* Steps while it runs: the status route is the cheap view of the tenant's active job. */
    const status = await call(`${base}/status?conversation_id=${conversationId}`, agent.token, { timeout: 15_000 }).catch(() => null);
    if (status?.ok) {
      const view = (await status.json().catch(() => ({}))) as JobStatus;
      /* Two tabs, or a turn queued behind another, can make the active job a different turn's, and
         its steps are not this message's progress. */
      const running = view.active_job && (jobId === null || view.active_job.id === jobId) ? view.active_job : null;
      if (running?.steps && running.steps.length > seen) {
        steps = running.steps.map((step) => step.text);
        for (const text of steps.slice(seen)) onStep?.(text);
        seen = steps.length;
      }
    }
    /* The conversation's own row decides when this turn stops. A turn waiting behind another one is
       not the active job, so the status route alone would end the wait early and read a reply that
       does not exist yet. */
    const read = await call(`${base}/conversations/${conversationId}`, agent.token, { timeout: 20_000 }).catch(() => null);
    if (!read?.ok) continue;
    conversation = (await read.json().catch(() => null)) as Conversation | null;
    const own = conversation ? ownJob(conversation) : undefined;
    if (own && settled(own.status)) break;
  }

  if (!conversation) throw new SiteAgentError("the workspace could not be read before the turn was over");
  const job = ownJob(conversation);
  /* Out of this request's room with the turn still running is not a failure and must never be
     turned into one: the turn goes on in the workspace, which has its own budget for it, and the
     answer is read back later by `readAgentTurn`. Reporting it here is what cut the owner's
     longest turns — hers needed ten minutes and twenty-eight seconds against a ten-minute room,
     and the chat said "the workspace did not finish this turn in time. Nothing was changed."
     while the turn had in fact changed the working copy and written a whole answer. */
  if (!settled(job?.status)) {
    return { reply: "", steps, conversationId, working: null, jobId, timings: job?.timings ?? null, unsettled: true };
  }
  if (job?.status === "error") {
    // The API says why in its own words; they are kept for the log, not shown to the owner.
    throw new SiteAgentError(job.error ? `the workspace stopped: ${job.error.slice(0, 300)}` : "the workspace stopped before finishing");
  }
  const reply = [...conversation.messages].reverse().find((entry) => entry.role === "assistant" && entry.text?.trim())?.text?.trim();
  if (!reply) throw new SiteAgentError("the workspace finished without an answer");
  return { reply, steps, conversationId, working: await readWorkingCopy(agent), jobId, timings: job?.timings ?? null };
}

/**
 * One turn read back later: what the workspace's conversation and job say about it now.
 *
 * The request that submitted a turn does not have to be the one that collects it. This is the
 * collecting half — the same conversation and job, asked again after the workspace has had its
 * own time. A job still running says so (`unsettled`), and one that failed carries the API's own
 * sentence, so the chat can answer in its words instead of inventing a ceiling.
 */
export async function readAgentTurn(agent: SiteAgent, conversationId: number, jobId: number | null): Promise<AgentAnswer> {
  /* Started before the conversation and awaited after it: the status read has a two-second room,
     so it has already settled by the time the reply exists and never delays the answer. */
  const sandboxRead = readSandboxAt(agent, conversationId).catch(() => null);
  const read = await call(`${agent.baseUrl}/chat/conversations/${conversationId}`, agent.token, { timeout: 20_000 });
  if (!read.ok) throw new SiteAgentError(`the workspace could not be read (${read.status})`);
  const conversation = (await read.json().catch(() => null)) as Conversation | null;
  if (!conversation) throw new SiteAgentError("the workspace did not describe that conversation");
  const job = (jobId !== null ? conversation.jobs?.find((entry) => entry.id === jobId) : undefined) ?? conversation.jobs?.[0];
  const done = job?.status === "done";
  const failed = job?.status === "error";
  return {
    reply: done ? [...conversation.messages].reverse().find((entry) => entry.role === "assistant" && entry.text?.trim())?.text?.trim() ?? "" : "",
    steps: [],
    conversationId,
    working: done ? await readWorkingCopy(agent) : null,
    jobId,
    timings: job?.timings ?? null,
    unsettled: !done && !failed,
    error: failed ? job?.error ?? "the workspace stopped before finishing" : null,
    sandbox: await sandboxRead,
  };
}

/**
 * The workspace's own condition, when the coordinator states one.
 *
 * Best-effort by design: the field is newer than this chat, so a 404, a 500 or a timeout all mean
 * the same thing here — no line — and never the owner's problem. Before the first message there is
 * no conversation to ask about, and the answer is no line rather than a guess.
 */
export async function readSandbox(agent: SiteAgent): Promise<SandboxState | null> {
  return readSandboxAt(agent, agent.conversationId);
}

async function readSandboxAt(agent: SiteAgent, conversationId: number | null): Promise<SandboxState | null> {
  if (!conversationId) return null;
  const answered = await call(`${agent.baseUrl}/chat/status?conversation_id=${conversationId}`, agent.token, { timeout: 2_000 });
  if (!answered.ok) return null;
  const body = (await answered.json().catch(() => null)) as { sandbox?: SandboxState | null } | null;
  return body?.sandbox ?? null;
}

/**
 * Ask the workspace to start, and ignore the answer.
 *
 * Opening the chat should start it while the owner is still typing, so the wait overlaps with
 * her writing. The route does not exist on every coordinator yet: a missing route, a slow one
 * and a failed one all leave the chat exactly as it was.
 */
export async function wakeSandbox(agent: SiteAgent): Promise<void> {
  await call(`${agent.baseUrl}/wake`, agent.token, { method: "POST", timeout: 10_000 }).catch(() => undefined);
}

/** What the workspace's own preview is doing, as it says it: the revision it holds, and whether
 *  that revision's runtime is prepared or still being built. Read on the page load so the window
 *  can say "preparing" instead of drawing a page that is not there yet. */
export type PreviewState = { identity: string | null; state: string; serving: string | null };

export async function readPreviewState(agent: SiteAgent): Promise<PreviewState | null> {
  const answered = await call(`${agent.baseUrl}/preview`, agent.token, { timeout: 3_000 }).catch(() => null);
  if (!answered?.ok) return null;
  const body = (await answered.json().catch(() => null)) as
    | { attempt?: { identity?: string | null; state?: string | null }; serving?: string | null }
    | null;
  if (!body) return null;
  const attempt = body.attempt ?? {};
  return {
    identity: attempt.identity ?? null,
    state: String(attempt.state ?? "absent"),
    serving: body.serving ?? null,
  };
}

/** What the workspace reports for the revision it prepared, including its source provenance
 *  when the runtime exposes it. A missing field stays null; callers never fill one in from
 *  another. */
export type PreparedRevision = {
  identity: string;
  state: string | null;
  baseCommit: string | null;
  tree: string | null;
};

/** Ask the workspace to prepare the revision the checkout holds, and answer with that revision's
 *  full record — or null when it has none to report.
 *
 *  The page does this when it finds a change whose revision is not on the workspace yet — the
 *  container may have been replaced since the change was made. `prepare` is idempotent by content,
 *  so a second ask is the same revision, and a failed one is reported by the state the page polls.
 *  The identity is the workspace's own name for what it built: the review's content is frozen
 *  against it (lib/review-content.ts), so it is returned rather than ignored. The base commit and
 *  exact source tree are read only when the workspace states them; neither is inferred from the
 *  other. */
export async function prepareWorkspaceRevision(agent: SiteAgent): Promise<PreparedRevision | null> {
  const answered = await call(`${agent.baseUrl}/prepare`, agent.token, { method: "POST", body: { serve: true }, timeout: 90_000 }).catch(
    () => null,
  );
  if (!answered?.ok) return null;
  const body = (await answered.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  const identity = text(body?.identity);
  if (!identity) return null;
  return {
    identity,
    state: text(body?.state),
    baseCommit: text(body?.base_commit ?? body?.baseCommit),
    tree: text(body?.tree ?? body?.source_tree ?? body?.sourceTree),
  };
}

export async function prepareWorkspace(agent: SiteAgent): Promise<string | null> {
  return (await prepareWorkspaceRevision(agent))?.identity ?? null;
}

/**
 * The workspace's immutable record for one prepared revision, read from `/preview`. The state
 * record names the revision's base commit and, when the runtime exposes it, the exact source tree.
 * An older workspace that does not state a field returns null for it; nothing is inferred.
 */
export async function readRevisionSnapshot(agent: SiteAgent, identity: string): Promise<PreparedRevision | null> {
  const answered = await call(`${agent.baseUrl}/preview`, agent.token, { timeout: 5_000 }).catch(() => null);
  if (!answered?.ok) return null;
  const body = (await answered.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return null;
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  const records = [body.attempt, body.serving]
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
  const matched = records.find((record) => text(record.identity) === identity);
  if (!matched) return null;
  return {
    identity,
    state: text(matched.state),
    baseCommit: text(matched.base_commit ?? matched.baseCommit),
    tree: text(matched.tree ?? matched.source_tree ?? matched.sourceTree),
  };
}

/**
 * The revision the workspace currently holds prepared from its working copy, read from `/preview`.
 *
 * The attempt record is the workspace's own answer for the checkout now; serving is only the last
 * good revision still answering when the newest one is preparing or failed, so it is used only
 * when no attempt record is stated. Nothing is prepared or changed by this read.
 */
export async function readCurrentPreparedRevision(agent: SiteAgent): Promise<PreparedRevision | null> {
  const answered = await call(`${agent.baseUrl}/preview`, agent.token, { timeout: 5_000 }).catch(() => null);
  if (!answered?.ok) return null;
  const body = (await answered.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return null;
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  const records = [body.attempt, body.serving].filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item),
  );
  const current = records.find((record) => text(record.identity));
  if (!current) return null;
  return {
    identity: text(current.identity)!,
    state: text(current.state),
    baseCommit: text(current.base_commit ?? current.baseCommit),
    tree: text(current.tree ?? current.source_tree ?? current.sourceTree),
  };
}

/** What the checkout holds now, read from the workspace rather than taken from the answer: a turn
 *  that says "done" still has to be drawn from the files it actually wrote. */
async function readWorkingCopy(agent: SiteAgent): Promise<WorkingCopy | null> {
  return call(`${agent.baseUrl}/working-copy`, agent.token, { timeout: 20_000 })
    .then(async (answer) => (answer.ok ? ((await answer.json().catch(() => null)) as WorkingCopy | null) : null))
    .catch((error) => {
      console.error(`[site-agent] ${agent.siteId} could not read the working copy`, error);
      return null;
    });
}
