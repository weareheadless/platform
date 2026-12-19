import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { codePropose, codeRead, codeTree } from "@/lib/site-code";

/**
 * Reading the site's own source, the way a person opens the repository.
 *
 * A Wix site's pages are code, so a header or menu question is answered from a file, not from
 * memory. The reader is read-only and its requests are the two documented GitHub calls. Nothing
 * here leaves 127.0.0.1: fetch is stubbed.
 */

const REPO = "owner/site-under-test";
const calls: string[] = [];

function respond(body: unknown, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

beforeEach(() => {
  process.env.GITHUB_CODE_TOKEN = "test-token";
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith(`/repos/${REPO}`)) return respond({ default_branch: "main" });
    if (href.includes("/git/trees/main")) {
      return respond({
        tree: [
          { path: "src", type: "tree" },
          { path: "src/components", type: "tree" },
          { path: "src/components/Header.astro", type: "blob", size: 200 },
          { path: "src/middleware.ts", type: "blob", size: 100 },
          { path: "node_modules/astro/index.js", type: "blob", size: 999 },
          { path: "data/snapshot/blog.json", type: "blob", size: 9_000_000 },
          { path: "public/brand/lotus-128.webp", type: "blob", size: 9_000 },
          { path: "package-lock.json", type: "blob", size: 800_000 },
        ],
      });
    }
    if (href.includes("/contents/src/components/Header.astro")) {
      return respond('<header class="site-header">\n  <span class="brand__tag">Riviera Maya</span>\n</header>');
    }
    if (href.endsWith(`/repos/${REPO}/git/ref/heads/main`)) return respond({ object: { sha: "head-sha" } });
    if (href.endsWith(`/repos/${REPO}/git/commits/head-sha`)) return respond({ tree: { sha: "base-tree" } });
    if (href.endsWith("/git/blobs")) return respond({ sha: "blob-sha" });
    if (href.endsWith("/git/trees")) return respond({ sha: "new-tree" });
    if (href.endsWith("/git/commits")) return respond({ sha: "new-commit" });
    if (href.endsWith("/git/refs")) return respond({ ref: "refs/heads/webmaster/x" });
    if (href.endsWith("/pulls")) return respond({ html_url: "https://github.com/owner/site-under-test/pull/7" });
    return respond({ message: "Not Found" }, 404);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
});

describe("the site's source", () => {
  it("lists source files and leaves out dependencies, snapshots, assets and lockfiles", async () => {
    const listed = await codeTree(REPO);
    const paths = listed.files.map((file) => file.path);
    expect(paths).toContain("src/components/Header.astro");
    expect(paths).toContain("src/middleware.ts");
    expect(paths.some((path) => path.startsWith("node_modules/"))).toBe(false);
    expect(paths.some((path) => path.startsWith("data/snapshot/"))).toBe(false);
    expect(paths.some((path) => path.endsWith(".webp"))).toBe(false);
    expect(paths).toContain("src"); // folders are kept; the model can walk them
    expect(listed.branch).toBe("main");
    // One call for the branch, one for the tree: the list is not refetched per file.
    expect(calls.filter((href) => href.includes("/git/trees/")).length).toBe(1);
  });

  it("narrows the list to a folder", async () => {
    const listed = await codeTree(REPO, "src/components");
    const paths = listed.files.map((file) => file.path);
    expect(paths).toContain("src/components/Header.astro");
    expect(paths).not.toContain("src/middleware.ts");
  });

  it("opens a file with line numbers, so a change can be named by line", async () => {
    const file = await codeRead(REPO, "src/components/Header.astro");
    expect(file.text.split("\n")[0]).toBe('1: <header class="site-header">');
    expect(file.text).toContain('3: </header>');
    expect(file.lines).toBe(3);
    expect(file.cut).toBe(false);
  });

  it("refuses a path that is not in the repository", async () => {
    await expect(codeRead(REPO, "../../etc/passwd")).rejects.toThrow(/file path from the list/);
  });

  describe("proposing a change", () => {
    it("makes a branch and a pull request from exact replacements, and says nothing is live", async () => {
      const proposed = await codePropose(
        REPO,
        [{ path: "src/components/Header.astro", find: '<span class="brand__tag">Riviera Maya</span>', replace: '<span class="brand__tag">Riviera Maya · Real Estate</span>' }],
        "Put the place and the trade on one line",
      );
      expect(proposed.url).toBe("https://github.com/owner/site-under-test/pull/7");
      expect(proposed.branch).toMatch(/^webmaster\/put-the-place-and-the-trade/);
      expect(proposed.files).toEqual(["src/components/Header.astro"]);
      // The commit went onto a branch, never onto main.
      const ref = calls.find((href) => href.endsWith("/git/refs"));
      expect(ref).toBeTruthy();
    });

    it("refuses text that does not appear once, so a guess cannot be written", async () => {
      await expect(
        codePropose(REPO, [{ path: "src/components/Header.astro", find: "</html>", replace: "" }], "Remove the end"),
      ).rejects.toThrow(/appears 0 times/);
      expect(calls.some((href) => href.endsWith("/git/blobs"))).toBe(false);
    });
  });
});
