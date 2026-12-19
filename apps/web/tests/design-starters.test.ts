import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { firstBuildCodeInstructions } from "@/lib/webmaster";

/**
 * Every design offers a starter: the design's own page copy, theme and menus as code under
 * `front/src/designs/<id>/site/`, copied over `src/site/` by the first build of a site that
 * chose it. The starter must be the site it claims to be (its slugs are `design.json`'s pages,
 * its theme names the design) and the prompt must point at it — never at a file the design no
 * longer ships, which is how a first build once looked for a `pack.json` that was never there.
 */
const designs = resolve(__dirname, "../../../front/src/designs");

const ids = readdirSync(designs, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_") && existsSync(join(designs, entry.name, "design.json")))
  .map((entry) => entry.name)
  .sort();

const slugsOf = (source: string) => [...source.matchAll(/^\s*"([a-z0-9-]+)":/gm)].map((match) => match[1]!);

describe("design starters", () => {
  it("finds the designs the picker offers", () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ids)("ships %s as a site the first build can copy", (id) => {
    const root = join(designs, id);
    const declared = JSON.parse(readFileSync(join(root, "design.json"), "utf8")) as { pages?: string[] };
    const config = join(root, "site", "config.ts");
    const index = join(root, "site", "pages", "index.ts");
    expect(existsSync(config), `${id}: site/config.ts`).toBe(true);
    expect(existsSync(index), `${id}: site/pages/index.ts`).toBe(true);

    // The starter's pages are exactly the pages the design declares; the first build copies the
    // whole starter, so a page missing here is a page the owner's site would not have.
    expect(slugsOf(readFileSync(index, "utf8"))).toEqual(declared.pages);
    for (const slug of declared.pages ?? []) {
      expect(existsSync(join(root, "site", "pages", `${slug}.ts`)), `${id}: site/pages/${slug}.ts`).toBe(true);
    }

    // The starter's theme names the design it was copied from, so the first build keeps it.
    expect(readFileSync(config, "utf8")).toContain(`design: "${id}"`);

    // The starter sits two levels deeper than src/site, and its page modules import the block
    // type from there. The first build fixes this one import back; a starter that kept the
    // src/site depth would point at nothing.
    const page = readFileSync(join(root, "site", "pages", `${declared.pages?.[0] ?? "home"}.ts`), "utf8");
    expect(page).toContain('from "../../../../../emdash-env"');
  });

  it.each(ids)("points the %s first build at that design's starter", (id) => {
    const site = { id: "site-a", design: id, direction: null } as unknown as Parameters<typeof firstBuildCodeInstructions>[0];
    const design = { id, name: id, recipe: "", direction: null, photos: undefined } as unknown as Parameters<typeof firstBuildCodeInstructions>[1];
    const prompt = firstBuildCodeInstructions(site, design);
    expect(prompt).toContain(`src/designs/${id}/site/`);
    expect(prompt).toContain(`src/designs/${id}/recipe.md`);
    expect(prompt).toContain(`cp src/designs/${id}/site/config.ts src/site/config.ts`);
    expect(prompt).not.toContain("pack.json");
  });
});
