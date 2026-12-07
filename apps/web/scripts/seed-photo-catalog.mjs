// Seed the shared photo catalogue (migration 0019) with the cleaning direction's own photo set,
// so a design with a shipped set is searchable from the catalogue with no API call.
//
//   node apps/web/scripts/seed-photo-catalog.mjs
//
// Writes through the Cloudflare D1 HTTP API. Credentials come from /SOCIAL/configs/cloudflare.env
// (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN), overridable from the environment. Idempotent:
// a row is upserted by Unsplash id, so running it twice changes nothing.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DB_ID = "56b0ffe4-7d75-45ce-b6f3-a0398e52a473";
const ENV_FILE = "/SOCIAL/configs/cloudflare.env";
const SET_FILE = fileURLToPath(new URL("../../../front/src/designs/hearth/directions/cleaning-service.photos.json", import.meta.url));

function envFromFile(path) {
  const values = {};
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const at = trimmed.indexOf("=");
      if (at < 0) continue;
      values[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    // No file: fall back to the environment alone.
  }
  return values;
}

const fileEnv = envFromFile(ENV_FILE);
const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? fileEnv.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN ?? fileEnv.CLOUDFLARE_API_TOKEN;
if (!account || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");

async function d1(sql, params = []) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${DB_ID}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  const body = await response.json();
  if (!body.success) throw new Error(`D1: ${JSON.stringify(body.errors)}`);
  return body.result;
}

const set = JSON.parse(readFileSync(SET_FILE, "utf8"));
const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

let written = 0;
for (const photo of set.photos) {
  const id = String(photo.id);
  await d1(
    `INSERT INTO photo_catalog
       (id, raw, width, height, color, blur_hash, description, alt, tags, photographer, photographer_username, photographer_url, download_location, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
     ON CONFLICT (id) DO UPDATE SET
       raw = excluded.raw, width = excluded.width, height = excluded.height, color = excluded.color,
       blur_hash = excluded.blur_hash, description = excluded.description, alt = excluded.alt, tags = excluded.tags,
       photographer = excluded.photographer, photographer_username = excluded.photographer_username,
       photographer_url = excluded.photographer_url, download_location = excluded.download_location`,
    [
      id,
      photo.raw,
      photo.width ?? null,
      photo.height ?? null,
      photo.dominantColor ?? null,
      null,
      photo.description ?? null,
      photo.description ?? null,
      JSON.stringify(photo.tags ?? []),
      photo.photographer ?? null,
      null,
      photo.photographerUrl ?? null,
      photo.downloadLocation ?? null,
      now,
    ],
  );
  written += 1;
}

const [{ results }] = await d1("SELECT COUNT(*) AS n FROM photo_catalog");
console.log(`seeded ${written} photos from ${set.photos.length} in the set; photo_catalog now holds ${results[0].n} rows`);
