#!/usr/bin/env node
/**
 * Drift check for the developer reference. Re-extracts routes and the D1 schema from code and
 * fails when a `docs/dev/` page disagrees in either direction: a route or table in code that the
 * page does not list, or one the page lists that no longer exists.
 *
 * Exit codes: 0 in sync, 1 drift (the diff says what to add or remove).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { collectAll, DOCS_BLOCKS, rewriteBlocks, ROOT } from "./lib.mjs";

function diffBlock(file, block, surface, data) {
  let before;
  try {
    before = readFileSync(join(ROOT, file), "utf8");
  } catch {
    return `${file}: missing (cannot read the page)`;
  }
  const { text } = rewriteBlocks(before, data, block.prefix);
  const open = surface === "tables" ? "<!-- docs:tables -->" : `<!-- docs:routes ${surface} -->`;
  const close = surface === "tables" ? "<!-- /docs:tables -->" : "<!-- /docs:routes -->";
  const start = before.indexOf(open);
  const end = before.indexOf(close, start + open.length);
  if (start < 0 || end < 0) {
    return `${file}: no ${open} block (or its closing marker)`;
  }
  const current = before.slice(start + open.length, end).trim();
  const expected = text.slice(text.indexOf(open) + open.length, text.indexOf(close, text.indexOf(open) + open.length)).trim();
  if (current === expected) return null;
  const currentLines = new Set(current.split("\n"));
  const expectedLines = new Set(expected.split("\n"));
  const missing = [...expectedLines].filter((line) => !currentLines.has(line));
  const stale = [...currentLines].filter((line) => !expectedLines.has(line));
  return [
    `${file}: ${surface} list is out of date (run \`npm run docs:extract\`)`,
    ...missing.slice(0, 25).map((line) => `  + ${line}`),
    ...(missing.length > 25 ? [`  + …${missing.length - 25} more`] : []),
    ...stale.slice(0, 25).map((line) => `  - ${line}`),
    ...(stale.length > 25 ? [`  - …${stale.length - 25} more`] : []),
  ].join("\n");
}

const data = collectAll();
const problems = [];

for (const [file, block] of Object.entries(DOCS_BLOCKS)) {
  for (const surface of block.surfaces) {
    const problem = diffBlock(file, block, surface, data);
    if (problem) problems.push(problem);
  }
}

const routeCount = Object.values(data.routes).reduce((sum, routes) => sum + routes.length, 0);
if (problems.length > 0) {
  console.error(`docs/dev drift: ${problems.length} problem(s)\n\n${problems.join("\n\n")}`);
  process.exit(1);
}
console.log(`docs/dev in sync: ${routeCount} routes, ${data.tables.length} tables.`);
