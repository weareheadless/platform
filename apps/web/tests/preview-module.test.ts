import { describe, expect, it } from "vitest";

import { rewriteModule } from "@/lib/preview-assets";

/**
 * A module's own imports, moved from the workspace's mount to our asset proxy.
 *
 * The workspace serves one revision under `/v1/workspace/preview/<identity>` and points the dev
 * server's root-absolute specifiers at it. That path does not exist on the dashboard, so a file
 * fetched through the proxy must not keep naming it — the page would arrive and its module graph
 * would not. This is the whole of the second half of that fix; the first half is the workspace's
 * own `_module_absolute`.
 */
const MOUNT = "/v1/workspace/preview/rev-3bb2f8d5";
const PREFIX = "https://app.test/c/customer-a/preview/proposal-1/asset";

describe("a proxied module", () => {
  it("names the proxy instead of the workspace for every import it holds", () => {
    const code = [
      'import { WIX_CLIENT_ID } from "/v1/workspace/preview/rev-3bb2f8d5/@id/__x00__astro:env/client";',
      'import "/v1/workspace/preview/rev-3bb2f8d5/src/scripts/hero-motion.ts";',
      'const img = "/v1/workspace/preview/rev-3bb2f8d5/images/lotus.png";',
    ].join("\n");
    const rewritten = rewriteModule(code, MOUNT, PREFIX);
    expect(rewritten).toContain(`from "${PREFIX}/@id/__x00__astro:env/client"`);
    expect(rewritten).toContain(`import "${PREFIX}/src/scripts/hero-motion.ts"`);
    expect(rewritten).toContain(`"${PREFIX}/images/lotus.png"`);
    expect(rewritten).not.toContain(MOUNT);
  });

  it("leaves a module with no mounted paths exactly as it was", () => {
    const code = 'import x from "https://cdn.example/x.js";';
    expect(rewriteModule(code, MOUNT, PREFIX)).toBe(code);
    expect(rewriteModule(code, "", PREFIX)).toBe(code);
  });
});
