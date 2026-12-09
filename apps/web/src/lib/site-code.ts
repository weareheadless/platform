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
 * (`GITHUB_READ_TOKEN`). Both are the same for every tenant in shape; only the repo name differs.
 */
import { requireSetting } from "./env";

const API = "https://api.github.com";
const TREE_MS = 5 * 60_000;
const FILE_CAP = 24_000;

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

async function github(path: string, accept: string): Promise<Response> {
  const token = await requireSetting("GITHUB_READ_TOKEN");
  return fetch(`${API}${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept,
      "user-agent": "WeAreHeadless/1.0",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15_000),
  });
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
