/**
 * Shared extraction for `docs/dev/`. Everything here reads the repository as it is on disk and
 * returns plain data; `extract.mjs` writes it into the reference pages and `check-drift.mjs`
 * re-runs it and fails when a page disagrees. See docs/dev/contributing.md.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries.sort()) {
    if (entry === "node_modules" || entry === ".next" || entry === ".open-next" || entry === ".wrangler") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Methods a module exports as route handlers (`export const GET`, `export async function POST`). */
function methodsOf(source) {
  const found = new Set();
  for (const method of HTTP_METHODS) {
    const patterns = [
      new RegExp(`export\\s+(?:async\\s+)?function\\s+${method}\\b`),
      new RegExp(`export\\s+const\\s+${method}\\s*[:=]`),
      new RegExp(`export\\s+\\{[^}]*\\bas\\s+${method}\\b`),
    ];
    if (patterns.some((pattern) => pattern.test(source))) found.add(method);
  }
  return [...found].sort((a, b) => HTTP_METHODS.indexOf(a) - HTTP_METHODS.indexOf(b));
}

function lineOf(source, pattern) {
  const index = source.search(pattern);
  return index < 0 ? 1 : source.slice(0, index).split("\n").length;
}

/** Next.js app-router segments to an explicit path: `(group)` drops, `[id]` becomes `:id`. */
function appRoutePath(segments) {
  const parts = segments
    .filter((segment) => !/^\(.*\)$/.test(segment))
    .map((segment) => {
      if (/^\[\[\.\.\..+\]\]$/.test(segment)) return "*";
      if (/^\[\.\.\..+\]$/.test(segment)) return "*";
      if (/^\[.+\]$/.test(segment)) return `:${segment.slice(1, -1)}`;
      return segment;
    });
  return `/${parts.join("/")}`.replace(/\/$/, "") || "/";
}

/** `apps/web/src/app/**\/route.ts` — the dashboard's HTTP surface. */
export function collectDashboardRoutes() {
  const appDir = join(ROOT, "apps/web/src/app");
  const routes = [];
  for (const file of walk(appDir)) {
    const rel = relative(appDir, file).split("\\").join("/");
    if (!rel.endsWith("route.ts")) continue;
    const segments = rel.split("/").slice(0, -1);
    const source = readFileSync(file, "utf8");
    const methods = methodsOf(source);
    routes.push({
      surface: "dashboard",
      method: methods.join(",") || "-",
      path: appRoutePath(segments),
      file: relative(ROOT, file).split("\\").join("/"),
      line: lineOf(source, new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${methods[0] ?? "GET"}\\b`)),
    });
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** Astro page file to a path: `index` drops, `[id]` becomes `:id`, `sitemap-[c].xml` keeps the dot. */
function astroRoutePath(rel) {
  let path = rel.replace(/\.(astro|ts)$/, "");
  const parts = path.split("/");
  if (parts[parts.length - 1] === "index") parts.pop();
  const mapped = parts.map((segment) => {
    if (/^\[\.\.\..+\]$/.test(segment)) return "*";
    if (/^\[.+\]$/.test(segment)) return `:${segment.slice(1, -1)}`;
    return segment.replace(/\[(\.\.\.)?(.+?)\]/g, (_all, dots, name) => (dots ? "*" : `:${name}`));
  });
  return `/${mapped.join("/")}`.replace(/\/$/, "") || "/";
}

function astroRoutes(dir, surface, label) {
  const routes = [];
  for (const file of walk(dir)) {
    if (!/\.(astro|ts)$/.test(file)) continue;
    const rel = relative(dir, file).split("\\").join("/");
    const source = readFileSync(file, "utf8");
    const methods = /\.astro$/.test(file) ? ["GET"] : methodsOf(source);
    const first = methods[0] ?? (/\bGET\b/.test(source) ? "GET" : "POST");
    routes.push({
      surface,
      method: methods.join(",") || "GET",
      path: astroRoutePath(rel),
      file: relative(ROOT, file).split("\\").join("/"),
      line: lineOf(source, new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${first}\\b`)),
      note: label,
    });
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path));
}

/** `site/src/pages/**` — the composed engine's routes (docs/dev/api/engine.md). */
export function collectEngineRoutes() {
  return astroRoutes(join(ROOT, "site/src/pages"), "engine", "engine");
}

/** `front/src/pages/**` — the default front template's routes (docs/dev/api/front.md). */
export function collectFrontRoutes() {
  return astroRoutes(join(ROOT, "front/src/pages"), "front", "front");
}

/** Split a CREATE TABLE body on top-level commas. */
function splitColumns(body) {
  const items = [];
  let depth = 0;
  let current = "";
  let inString = null;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (inString) {
      current += char;
      if (char === inString) inString = null;
      continue;
    }
    if (char === "'" || char === '"') {
      inString = char;
      current += char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      items.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(current);
  return items;
}

function parseCreateBody(body) {
  const columns = [];
  for (const item of splitColumns(body)) {
    const withoutComments = item
      .split("\n")
      .map((line) => line.replace(/--.*$/, "").trim())
      .filter(Boolean)
      .join(" ");
    if (!withoutComments) continue;
    if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(withoutComments)) continue;
    const name = withoutComments.split(/\s+/)[0].replace(/^["`[]|["`\]]$/g, "");
    if (!name) continue;
    columns.push(name);
  }
  return columns;
}

/**
 * The effective D1 schema, replayed through `migrations/*.sql` in order: CREATE TABLE, ADD/DROP
 * COLUMN, DROP TABLE and the rebuild pattern (`CREATE x_new` … `DROP x` … `RENAME TO x`).
 */
export function collectTables() {
  const dir = join(ROOT, "migrations");
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const tables = new Map();

  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8");
    const create = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([\w]+)["`]?\s*\(/gi;
    let match;
    while ((match = create.exec(sql))) {
      const name = match[1];
      // Find the matching closing paren of the column list.
      let depth = 1;
      let index = create.lastIndex;
      while (index < sql.length && depth > 0) {
        if (sql[index] === "(") depth += 1;
        else if (sql[index] === ")") depth -= 1;
        index += 1;
      }
      const body = sql.slice(create.lastIndex, index - 1);
      const existing = tables.get(name);
      tables.set(name, {
        name,
        columns: parseCreateBody(body),
        sources: existing ? [...new Set([...existing.sources, file])] : [file],
      });
      create.lastIndex = index;
    }

    for (const add of sql.matchAll(/ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+ADD\s+COLUMN\s+["`]?(\w+)["`]?/gi)) {
      const table = tables.get(add[1]);
      if (!table) continue;
      if (!table.columns.includes(add[2])) table.columns.push(add[2]);
      if (!table.sources.includes(file)) table.sources.push(file);
    }
    for (const drop of sql.matchAll(/ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+DROP\s+COLUMN\s+["`]?(\w+)["`]?/gi)) {
      const table = tables.get(drop[1]);
      if (!table) continue;
      table.columns = table.columns.filter((column) => column !== drop[2]);
      if (!table.sources.includes(file)) table.sources.push(file);
    }
    for (const drop of sql.matchAll(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?(\w+)["`]?/gi)) {
      tables.delete(drop[1]);
    }
    for (const rename of sql.matchAll(/ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+RENAME\s+TO\s+["`]?(\w+)["`]?/gi)) {
      const table = tables.get(rename[1]);
      if (!table) continue;
      tables.delete(rename[1]);
      table.name = rename[2];
      table.sources = [...new Set([...table.sources, file])];
      tables.set(rename[2], table);
    }
  }

  return [...tables.values()]
    .map((table) => ({
      name: table.name,
      columns: table.columns,
      sources: table.sources.sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function collectAll() {
  return {
    routes: {
      dashboard: collectDashboardRoutes(),
      engine: collectEngineRoutes(),
      front: collectFrontRoutes(),
    },
    tables: collectTables(),
  };
}

/** Markdown table for one surface: method, path, handler. `prefix` reaches the repo root. */
export function renderRoutes(routes, prefix = "../") {
  const lines = ["| Method | Path | Handler |", "| --- | --- | --- |"];
  for (const route of routes) {
    lines.push(`| \`${route.method}\` | \`${route.path}\` | [\`${route.file}:${route.line}\`](${prefix}${route.file}#L${route.line}) |`);
  }
  return lines.join("\n");
}

/** Markdown table for the effective D1 schema. `prefix` reaches the repo root. */
export function renderTables(tables, prefix = "../") {
  const lines = ["| Table | Columns | Defined in |", "| --- | --- | --- |"];
  for (const table of tables) {
    lines.push(`| \`${table.name}\` | ${table.columns.length} | ${table.sources.map((file) => `[\`${file}\`](${prefix}migrations/${file})`).join(", ")} |`);
  }
  return lines.join("\n");
}

/**
 * Replace the body of every `<!-- docs:routes <surface> -->` / `<!-- docs:tables -->` block with
 * freshly rendered content; return the new text and the number of blocks changed. `prefix` is the
 * relative path from the page to the repository root, used for the file links.
 */
export function rewriteBlocks(text, data, prefix = "../") {
  let updated = text;
  let changed = 0;
  const replace = (open, close, body) => {
    const start = updated.indexOf(open);
    if (start < 0) return;
    const end = updated.indexOf(close, start + open.length);
    if (end < 0) return;
    const next = `${open}\n${body}\n`;
    const current = updated.slice(start, end + close.length);
    const replaced = `${next}${close}`;
    if (current !== replaced) changed += 1;
    updated = `${updated.slice(0, start)}${replaced}${updated.slice(end + close.length)}`;
  };
  for (const [surface, routes] of Object.entries(data.routes)) {
    replace(`<!-- docs:routes ${surface} -->`, "<!-- /docs:routes -->", renderRoutes(routes, prefix));
  }
  replace("<!-- docs:tables -->", "<!-- /docs:tables -->", renderTables(data.tables, prefix));
  return { text: updated, changed };
}

/** Page → generated surfaces and the relative path from that page to the repo root. */
export const DOCS_BLOCKS = {
  "docs/dev/api/dashboard.md": { surfaces: ["dashboard"], prefix: "../../../" },
  "docs/dev/api/engine.md": { surfaces: ["engine"], prefix: "../../../" },
  "docs/dev/api/front.md": { surfaces: ["front"], prefix: "../../../" },
  "docs/dev/data-model.md": { surfaces: ["tables"], prefix: "../../" },
};

export { ROOT };
