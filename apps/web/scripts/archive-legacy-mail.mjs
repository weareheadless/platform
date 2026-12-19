#!/usr/bin/env node
/**
 * Read-only archive of legacy Mailflare resources.
 *
 * For each resource in the manifest it exports:
 *   - the Cloudflare D1 database: schema + SQL dump + per-table JSONL (non-FTS tables),
 *   - the R2 mail buckets: every object preserved under r2/<bucket>/<key>,
 *   - one .eml per message (the archived raw message when raw_r2_key exists, otherwise a MIME
 *     rendering from the row's headers and text/html body),
 *   - every message attachment to attachments/<message_id>/<filename>,
 *   - counts.json per resource and manifest.json for the run.
 *
 * Everything is written 0600 (directories 0700) under --out. It only performs reads: SELECTs
 * through the D1 query API and GETs on R2 objects. Nothing is deleted or modified.
 *
 * Usage:
 *   node apps/web/scripts/archive-legacy-mail.mjs \
 *     --manifest /path/to/manifest.json \
 *     [--out /home/admin/.cache/opencode-tmp/opencode/archive/mailflare-2026-12-18] \
 *     [--env-file /SOCIAL/configs/cloudflare.env]
 *
 * Manifest: { "resources": [{ "label", "databaseId", "databaseName", "buckets": [...] }] }.
 * The operator token and account id come from CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID or the
 * env file (read internally; values are never printed).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

function parseEnvFile(path) {
  if (!path || !existsSync(path)) return {};
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

const apiBase = (arg("api-base") || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
const manifestPath = arg("manifest");
if (!manifestPath) {
  console.error("archive-legacy-mail: --manifest is required");
  process.exit(2);
}
const outRoot = resolve(arg("out") || "/home/admin/.cache/opencode-tmp/opencode/archive/mailflare-2026-12-18");
const envFromFile = parseEnvFile(arg("env-file"));
const token = process.env.CLOUDFLARE_API_TOKEN || envFromFile.CLOUDFLARE_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || envFromFile.CLOUDFLARE_ACCOUNT_ID;
if (!token || !accountId) {
  console.error("archive-legacy-mail: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required (env or --env-file)");
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const resources = Array.isArray(manifest) ? manifest : manifest.resources;
if (!Array.isArray(resources) || !resources.length) {
  console.error("archive-legacy-mail: manifest has no resources");
  process.exit(2);
}

function makeDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  try {
    chmodSync(path, 0o700);
  } catch {
    /* best effort on existing dirs */
  }
}

function writePrivate(path, data) {
  const dir = dirname(path);
  makeDir(dir);
  writeFileSync(path, data, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function safeSegment(value) {
  return String(value ?? "unnamed").replace(/[^A-Za-z0-9._@+-]/g, "_").slice(0, 180) || "unnamed";
}

function safeRelativeKey(key) {
  const parts = String(key)
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  if (!parts.length || parts.some((part) => part === "..")) throw new Error(`unsafe R2 key: ${String(key).slice(0, 120)}`);
  return join(...parts);
}

async function apiJson(method, path, body) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    envelope = null;
  }
  if (!response.ok || (envelope && envelope.success === false)) {
    const errors = Array.isArray(envelope?.errors)
      ? envelope.errors.map((entry) => `${entry.code ?? ""} ${entry.message ?? ""}`).join("; ")
      : text.slice(0, 200);
    throw new Error(`${method} ${path} -> ${response.status} ${errors}`);
  }
  return envelope ?? text;
}

async function download(path) {
  const response = await fetch(`${apiBase}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`GET ${path} -> ${response.status} ${text.slice(0, 160)}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function d1Query(databaseId, sql) {
  const envelope = await apiJson("POST", `/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`, { sql });
  const first = envelope?.result?.[0];
  if (!first || first.success === false) throw new Error(`D1 query failed: ${JSON.stringify(first?.errors ?? first ?? envelope).slice(0, 300)}`);
  return first.results ?? [];
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replace(/\0/g, "\\0").replace(/'/g, "''")}'`;
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

function isSkippedTable(name, sql) {
  if (name === "_cf_KV") return true;
  if (name.startsWith("sqlite_")) return true;
  if (/^CREATE\s+VIRTUAL\b/i.test(sql || "")) return true;
  if (name.startsWith("messages_fts")) return true;
  return false;
}

function base64Lines(text) {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  return encoded.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

function renderEml(row, attachments) {
  const id = String(row.id ?? "message");
  const created = Number(row.created_at);
  const date = Number.isFinite(created) && created > 0 ? new Date(created * 1000).toUTCString() : new Date().toUTCString();
  const headers = [];
  headers.push(`From: ${row.from_addr ?? ""}`);
  headers.push(`To: ${row.to_addr ?? ""}`);
  if (row.cc_addr) headers.push(`Cc: ${row.cc_addr}`);
  if (row.bcc_addr) headers.push(`Bcc: ${row.bcc_addr}`);
  headers.push(`Subject: ${String(row.subject ?? "").replace(/[\r\n]+/g, " ")}`);
  headers.push(`Date: ${date}`);
  headers.push(`Message-ID: ${row.provider_message_id || `<${id}@legacy-mailflare.invalid>`}`);
  if (row.in_reply_to) headers.push(`In-Reply-To: ${row.in_reply_to}`);
  if (row.references_header) headers.push(`References: ${row.references_header}`);
  headers.push(`X-Mailflare-Id: ${id}`);
  if (row.direction) headers.push(`X-Mailflare-Direction: ${row.direction}`);
  if (row.status) headers.push(`X-Mailflare-Status: ${row.status}`);
  headers.push("MIME-Version: 1.0");

  const text = typeof row.text_body === "string" ? row.text_body : "";
  const html = typeof row.html_body === "string" ? row.html_body : "";
  if (text && html) {
    const boundary = `----mailflare-${id.replace(/[^A-Za-z0-9]/g, "") || "message"}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    return [
      headers.join("\r\n"),
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Lines(text),
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Lines(html),
      `--${boundary}--`,
      "",
    ].join("\r\n");
  }
  if (html) {
    headers.push("Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64");
    return `${headers.join("\r\n")}\r\n\r\n${base64Lines(html)}\r\n`;
  }
  headers.push("Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64");
  return `${headers.join("\r\n")}\r\n\r\n${base64Lines(text)}\r\n`;
}

async function listBucketObjects(bucket) {
  const objects = [];
  let cursor = "";
  for (let page = 0; page < 10000; page += 1) {
    const query = new URLSearchParams({ per_page: "1000" });
    if (cursor) query.set("cursor", cursor);
    const envelope = await apiJson(
      "GET",
      `/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects?${query.toString()}`,
    );
    const batch = Array.isArray(envelope?.result) ? envelope.result : [];
    objects.push(...batch);
    const info = envelope?.result_info ?? {};
    if (!info.is_truncated || !info.cursor) break;
    cursor = info.cursor;
  }
  return objects;
}

async function archiveResource(resource) {
  const label = safeSegment(resource.label ?? resource.databaseName ?? resource.databaseId);
  const resourceDir = join(outRoot, label);
  makeDir(resourceDir);
  const count = {
    label,
    databaseId: resource.databaseId ?? null,
    databaseName: resource.databaseName ?? null,
    d1: { tables: 0, rows: 0, byTable: {} },
    r2: { buckets: {}, objects: 0, bytes: 0 },
    messages: 0,
    eml: { raw: 0, rendered: 0 },
    attachments: { rows: 0, saved: 0, missing: [] },
  };

  const r2Files = new Map();
  const buckets = Array.isArray(resource.buckets) ? resource.buckets.filter(Boolean) : [];
  for (const bucket of buckets) {
    const bucketCount = { objects: 0, bytes: 0 };
    const objects = await listBucketObjects(bucket);
    for (const object of objects) {
      const key = String(object.key);
      const encodedKey = key.split("/").map(encodeURIComponent).join("/");
      const bytes = await download(
        `/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodedKey}`,
      );
      const target = join(resourceDir, "r2", safeSegment(bucket), safeRelativeKey(key));
      if (!resolve(target).startsWith(resolve(resourceDir, "r2") + sep)) throw new Error(`unsafe R2 path for ${key}`);
      writePrivate(target, bytes);
      r2Files.set(`${bucket}\u0000${key}`, { bytes, bucket });
      r2Files.set(key, { bytes, bucket });
      bucketCount.objects += 1;
      bucketCount.bytes += bytes.length;
      count.r2.objects += 1;
      count.r2.bytes += bytes.length;
    }
    count.r2.buckets[bucket] = bucketCount;
  }

  const tableRows = new Map();
  let messages = [];
  let attachments = [];
  if (resource.databaseId) {
    const tables = (await d1Query(resource.databaseId, "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL ORDER BY name"))
      .filter((table) => !isSkippedTable(table.name, table.sql));
    const tableNames = new Set(tables.map((table) => table.name));
    const indexes = (await d1Query(resource.databaseId, "SELECT name, sql, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")).filter(
      (index) => tableNames.has(index.tbl_name),
    );
    const schemaSql = [...tables.map((table) => `${table.sql};`), ...indexes.map((index) => `${index.sql};`)].join("\n\n");
    writePrivate(join(resourceDir, "d1", "schema.sql"), `${schemaSql}\n`);
    writePrivate(join(resourceDir, "d1", "sqlite_master.json"), `${JSON.stringify({ tables, indexes }, null, 2)}\n`);

    const dumpLines = ["BEGIN TRANSACTION;", schemaSql];
    for (const table of tables) {
      const rows = [];
      const PAGE = 500;
      for (let offset = 0; offset < 10_000_000; offset += PAGE) {
        const batch = await d1Query(
          resource.databaseId,
          `SELECT * FROM ${quoteIdent(table.name)} LIMIT ${PAGE} OFFSET ${offset}`,
        );
        rows.push(...batch);
        if (batch.length < PAGE) break;
      }
      tableRows.set(table.name, rows);
      count.d1.tables += 1;
      count.d1.rows += rows.length;
      count.d1.byTable[table.name] = rows.length;
      writePrivate(
        join(resourceDir, "d1", "tables", `${safeSegment(table.name)}.jsonl`),
        rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""),
      );
      for (const row of rows) {
        const columns = Object.keys(row);
        dumpLines.push(
          `INSERT INTO ${quoteIdent(table.name)} (${columns.map(quoteIdent).join(", ")}) VALUES (${columns.map((column) => sqlLiteral(row[column])).join(", ")});`,
        );
      }
    }
    dumpLines.push("COMMIT;");
    writePrivate(join(resourceDir, "d1", `${safeSegment(resource.databaseName ?? resource.databaseId)}.sql`), `${dumpLines.join("\n")}\n`);
    messages = tableRows.get("messages") ?? [];
    attachments = messageLike(tableRows, "message_attachments");
  }

  const attachmentsByMessage = new Map();
  for (const row of attachments) {
    const messageId = String(row.message_id ?? "");
    const list = attachmentsByMessage.get(messageId) ?? [];
    list.push(row);
    attachmentsByMessage.set(messageId, list);
  }

  count.messages = messages.length;
  count.attachments.rows = attachments.length;
  const usedMessageFiles = new Set();
  for (let index = 0; index < messages.length; index += 1) {
    const row = messages[index];
    const id = String(row.id ?? `message-${index + 1}`);
    let filename = `${safeSegment(id)}.eml`;
    for (let suffix = 2; usedMessageFiles.has(filename); suffix += 1) filename = `${safeSegment(id)}-${suffix}.eml`;
    usedMessageFiles.add(filename);
    const rawKey = typeof row.raw_r2_key === "string" ? row.raw_r2_key : null;
    const raw = rawKey ? r2Files.get(rawKey) : null;
    if (raw) {
      writePrivate(join(resourceDir, "messages", filename), raw.bytes);
      count.eml.raw += 1;
    } else {
      writePrivate(join(resourceDir, "messages", filename), renderEml(row, attachmentsByMessage.get(id) ?? []));
      count.eml.rendered += 1;
    }
    const msgAttachments = attachmentsByMessage.get(id) ?? [];
    const usedNames = new Set();
    for (const attachment of msgAttachments) {
      const r2Key = typeof attachment.r2_key === "string" ? attachment.r2_key : "";
      const file = r2Files.get(r2Key);
      const originalName = String(attachment.filename || r2Key.split("/").pop() || attachment.id || "attachment");
      let name = safeSegment(originalName);
      for (let suffix = 2; usedNames.has(name); suffix += 1) {
        const dot = name.lastIndexOf(".");
        name = dot > 0 ? `${name.slice(0, dot)}-${suffix}${name.slice(dot)}` : `${name}-${suffix}`;
      }
      usedNames.add(name);
      if (!file) {
        count.attachments.missing.push({ messageId: id, filename: originalName, r2Key });
        continue;
      }
      writePrivate(join(resourceDir, "attachments", safeSegment(id), name), file.bytes);
      count.attachments.saved += 1;
    }
  }
  writePrivate(join(resourceDir, "counts.json"), `${JSON.stringify(count, null, 2)}\n`);
  return count;
}

function messageLike(tableRows, name) {
  return tableRows.get(name) ?? [];
}

makeDir(outRoot);
const startedAt = new Date().toISOString();
const results = [];
for (const resource of resources) {
  const result = await archiveResource(resource);
  results.push(result);
  console.log(JSON.stringify({ label: result.label, d1Rows: result.d1.rows, r2Objects: result.r2.objects, messages: result.messages, eml: result.eml, attachments: result.attachments }));
}
const manifestOut = {
  generatedAt: startedAt,
  archive: outRoot,
  resources: results,
  totals: {
    d1Rows: results.reduce((sum, item) => sum + item.d1.rows, 0),
    r2Objects: results.reduce((sum, item) => sum + item.r2.objects, 0),
    r2Bytes: results.reduce((sum, item) => sum + item.r2.bytes, 0),
    messages: results.reduce((sum, item) => sum + item.messages, 0),
    attachmentsSaved: results.reduce((sum, item) => sum + item.attachments.saved, 0),
  },
};
writePrivate(join(outRoot, "manifest.json"), `${JSON.stringify(manifestOut, null, 2)}\n`);
console.log(JSON.stringify({ archive: outRoot, totals: manifestOut.totals }));
