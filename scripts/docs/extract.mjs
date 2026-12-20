#!/usr/bin/env node
/**
 * Rewrite the generated blocks in `docs/dev/` from code. Run after adding, removing or renaming a
 * route, a page or a migration; `npm run docs:check` (part of `npm test`) fails until you do.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { collectAll, DOCS_BLOCKS, rewriteBlocks, ROOT } from "./lib.mjs";

const data = collectAll();
let changed = 0;

for (const [file, block] of Object.entries(DOCS_BLOCKS)) {
  const path = join(ROOT, file);
  let before;
  try {
    before = readFileSync(path, "utf8");
  } catch {
    console.error(`missing page ${file}; create it with its docs blocks first`);
    process.exit(1);
  }
  const { text, changed: count } = rewriteBlocks(before, data, block.prefix);
  if (text !== before) {
    writeFileSync(path, text);
    changed += count;
    console.log(`updated ${file}`);
  }
}

const perSurface = Object.entries(data.routes)
  .map(([name, routes]) => `${name} ${routes.length}`)
  .join(", ");
console.log(`${perSurface}, tables ${data.tables.length}; ${changed} block(s) updated.`);
