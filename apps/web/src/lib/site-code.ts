/**
 * The site's own source, read-only.
 *
 * A Wix Headless site's pages are code in a repository, and the assistant is asked about things
 * that live only there — the header lockup, a breakpoint, a section's markup. Reading Wix's CMS
 * was never going to answer those, and without this the model described the site from memory
 * (it said a header already read words it had never seen). This is the same read a person does
 * with an editor: list the files, open one, get numbered lines.
 *
 * Nothing here writes. A change is still a release of that repository, and the platform runs no
 * shell, build or deploy for a customer (`docs/ROADMAP.md`); this gives the model the evidence
 * to say exactly what has to change, instead of refusing and asking a question.
 *
 * The repository is a per-site mapping (`sites.code_repo`), the credential one platform secret
 * (`GITHUB_CODE_TOKEN`). Both are the same for every tenant in shape; only the repo name differs.
 */
import { requireSetting, setting } from "./env";

const API = "https://api.github.com";
const TREE_MS = 5 * 60_000;
const FILE_CAP = 120_000;

export type CodeFile = { path: string; type: "blob" | "tree"; size: number | null };

/** Directories that are never source, and files a model cannot use. */
const SKIP = [
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.git(\/|$)/,
  /(^|\/)\.wix(\/|$)/,
  /(^|\/)dist(\/|$)/,
  /(^|\/)\.next(\/|$)/,
  /(^|\/)\.open-next(\/|$)/,
  /(^|\/)data\/snapshot(\/|$)/,
  /(^|\/)public\/(?!brand\/)/,
  /(^|\/)package-lock\.json$/,
  /\.(png|jpe?g|webp|avif|gif|ico|woff2?|ttf|mp4|zip)$/i,
];

const trees = new Map<string, { at: number; branch: string; files: CodeFile[] }>();

async function github(path: string, accept: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const token = await requireSetting("GITHUB_CODE_TOKEN");
  return fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept,
      "user-agent": "WeAreHeadless/1.0",
      "x-github-api-version": "2022-11-28",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
}

/** Is a GitHub credential configured at all? The repository mapping alone is not enough. */
export async function codeConfigured(): Promise<boolean> {
  return Boolean(await setting("GITHUB_CODE_TOKEN"));
}

/** The default branch and every path in it, one request, kept for the isolate's life. */
async function tree(repo: string): Promise<{ branch: string; files: CodeFile[] }> {
  const cached = trees.get(repo);
  if (cached && Date.now() - cached.at < TREE_MS) return cached;
  const info = await github(`/repos/${repo}`, "application/vnd.github+json");
  if (!info.ok) throw new Error(`The site's repository ${repo} is not readable (${info.status}).`);
  const branch = String((await info.json()).default_branch ?? "main");
  const listed = await github(`/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, "application/vnd.github+json");
  if (!listed.ok) throw new Error(`The file list of ${repo} could not be read (${listed.status}).`);
  const entries = (await listed.json()).tree as { path?: string; type?: string; size?: number }[] | undefined;
  const files: CodeFile[] = (entries ?? [])
    .filter((entry) => entry.path && (entry.type === "blob" || entry.type === "tree"))
    .filter((entry) => !SKIP.some((rule) => rule.test(entry.path!)))
    .map((entry) => ({ path: entry.path!, type: entry.type as "blob" | "tree", size: entry.size ?? null }));
  const value = { at: Date.now(), branch, files };
  trees.set(repo, value);
  return value;
}

export async function codeTree(repo: string, prefix = "", limit = 250): Promise<{ branch: string; files: CodeFile[]; count: number; cut: boolean }> {
  const { branch, files } = await tree(repo);
  const clean = prefix.trim().replace(/^\/+/, "");
  const matching = clean ? files.filter((file) => file.path.startsWith(clean)) : files;
  return { branch, files: matching.slice(0, limit), count: matching.length, cut: matching.length > limit };
}

/** One file, with line numbers so a change can be named by line. */
export async function codeRead(repo: string, path: string): Promise<{ path: string; lines: number; text: string; cut: boolean }> {
  const clean = path.trim().replace(/^\/+/, "");
  if (!clean || clean.includes("..")) throw new Error("code_read needs a file path from the list.");
  const { branch } = await tree(repo);
  const response = await github(`/repos/${repo}/contents/${clean.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(branch)}`, "application/vnd.github.raw");
  if (!response.ok) throw new Error(`${clean} could not be read (${response.status}).`);
  const raw = await response.text();
  const numbered = raw.split("\n").map((line, index) => `${index + 1}: ${line}`).join("\n");
  const cut = numbered.length > FILE_CAP;
  return { path: clean, lines: raw.split("\n").length, text: cut ? numbered.slice(0, FILE_CAP) : numbered, cut };
}

/**
 * Propose a change: a branch with one exact replacement per file, and a pull request.
 *
 * The platform does not merge it, build it or release it — a proposal is a proposal, and the
 * release stays a deliberate act by whoever runs the site. What this buys is the step the owner
 * kept asking for: instead of "that is code", the change itself, written against the file the
 * assistant just read, waiting for a person to look at it.
 *
 * Each `find` must appear exactly once in its file. A model that has not read the file gets a
 * refusal naming the count, which sends it back to code_read instead of writing a guess.
 */
export type ProposedEdit = { path: string; find: string; replace: string };

export async function codePropose(repo: string, edits: ProposedEdit[], message: string): Promise<{ branch: string; url: string; files: string[]; pullRequest: boolean }> {
  if (!edits.length) throw new Error("code_propose needs at least one file edit.");
  const { branch } = await tree(repo);
  const info = await github(`/repos/${repo}`, "application/vnd.github+json");
  if (!info.ok) throw new Error(`The site's repository ${repo} is not readable (${info.status}).`);
  const base = await github(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, "application/vnd.github+json");
  if (!base.ok) throw new Error(`The ${branch} branch could not be read (${base.status}).`);
  const head = (await base.json()).object.sha as string;
  const commit = await github(`/repos/${repo}/git/commits/${head}`, "application/vnd.github+json");
  const baseTree = (await commit.json()).tree.sha as string;

  const blobs: { path: string; mode: string; type: string; sha: string }[] = [];
  for (const edit of edits) {
    if (!edit.path?.trim() || !edit.find?.trim()) throw new Error("every edit needs a path and the exact text to replace.");
    const current = await github(`/repos/${repo}/contents/${edit.path.trim().split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(branch)}`, "application/vnd.github.raw");
    if (!current.ok) throw new Error(`${edit.path} could not be read (${current.status}).`);
    const text = await current.text();
    const occurrences = text.split(edit.find).length - 1;
    if (occurrences !== 1) throw new Error(`"${edit.find.slice(0, 80)}" appears ${occurrences} times in ${edit.path}, not once. Read the file with code_read and replace text that is unique to it.`);
    const next = text.replace(edit.find, edit.replace);
    const blob = await github(`/repos/${repo}/git/blobs`, "application/vnd.github+json", { method: "POST", body: { content: next, encoding: "utf-8" } });
    if (!blob.ok) throw new Error(`The change to ${edit.path} could not be prepared (${blob.status}).`);
    blobs.push({ path: edit.path.trim(), mode: "100644", type: "blob", sha: (await blob.json()).sha });
  }

  const createdTree = await github(`/repos/${repo}/git/trees`, "application/vnd.github+json", { method: "POST", body: { base_tree: baseTree, tree: blobs } });
  if (!createdTree.ok) throw new Error(`The changed tree could not be written (${createdTree.status}).`);
  const treeSha = (await createdTree.json()).sha as string;
  const createdCommit = await github(`/repos/${repo}/git/commits`, "application/vnd.github+json", {
    method: "POST",
    body: { message: `${message}\n\nProposed by the site's webmaster; not released.`, tree: treeSha, parents: [head] },
  });
  if (!createdCommit.ok) throw new Error(`The commit could not be written (${createdCommit.status}).`);
  const commitSha = (await createdCommit.json()).sha as string;
  const slug = message.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "change";
  const name = `webmaster/${slug}-${Date.now().toString(36)}`;
  const createdRef = await github(`/repos/${repo}/git/refs`, "application/vnd.github+json", {
    method: "POST",
    body: { ref: `refs/heads/${name}`, sha: commitSha },
  });
  if (!createdRef.ok) throw new Error(`The branch could not be created (${createdRef.status}).`);
  const pr = await github(`/repos/${repo}/pulls`, "application/vnd.github+json", {
    method: "POST",
    body: {
      title: message,
      head: name,
      base: branch,
      body: `Proposed by the site's webmaster from the owner's conversation. Nothing is live; a release still has to be made.\n\nFiles: ${edits.map((edit) => edit.path).join(", ")}`,
    },
  });
  /* A credential may be allowed to write the branch but not to open a pull request (fine-grained
     tokens separate the two). The branch is the proposal either way; without PR scope the link
     opens the same comparison in the browser. */
  if (!pr.ok) {
    if (pr.status !== 403 && pr.status !== 404 && pr.status !== 422) {
      throw new Error(`The branch ${name} was made but the pull request was refused (${pr.status}): ${(await pr.text()).slice(0, 200)}`);
    }
    return { branch: name, url: `https://github.com/${repo}/compare/${branch}...${name}?expand=1`, files: edits.map((edit) => edit.path), pullRequest: false };
  }
  const pull = await pr.json();
  return { branch: name, url: pull.html_url as string, files: edits.map((edit) => edit.path), pullRequest: true };
}
