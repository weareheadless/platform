#!/usr/bin/env node
/**
 * Set a tenant's Wix CLI API key through POST /api/ops/wix-cli-api-key.
 *
 * Reads the key JSON from stdin (or from WIX_API_KEY_PATH / ~/.wix/auth/api-key.json when stdin
 * is empty): the route body is { customerId, key, accountId }. Accepts either `{key, accountId}`
 * or the CLI's own ~/.wix/auth/api-key.json shape `{token, accountId, userInfo}`; only the key
 * and accountId are sent. It never prints the key or any input field: stdout carries names,
 * status and sha256 fingerprints only.
 *
 *   printf '%s' '{"key":"…","accountId":"…"}' | CUSTOMER_ID=cust_… OPS_TOKEN=… node apps/web/scripts/set-wix-cli-api-key.mjs
 *
 * Optional: DASHBOARD_URL (default https://app.weareheadless.com), WIX_API_KEY_PATH.
 * The ops token is read from the environment, never argv.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const customerId = (process.env.CUSTOMER_ID ?? "").trim();
const opsToken = (process.env.OPS_TOKEN ?? "").trim();
const dashboard = (process.env.DASHBOARD_URL ?? "https://app.weareheadless.com").replace(/\/+$/, "");

if (!customerId || !opsToken) {
  console.error("CUSTOMER_ID and OPS_TOKEN are required");
  process.exit(2);
}

const fingerprint = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 16);

async function readStdin() {
  if (process.stdin.isTTY) return "";
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8").trim();
  } catch {
    return "";
  }
}

const configuredPath = process.env.WIX_API_KEY_PATH?.trim();
let rawText = "";
if (configuredPath) {
  try {
    rawText = (await readFile(configuredPath, "utf8")).trim();
  } catch {
    console.error("the api-key file could not be read");
    process.exit(1);
  }
} else {
  rawText = await readStdin();
  if (!rawText) {
    const keyPath = join(homedir(), ".wix", "auth", "api-key.json");
    try {
      rawText = (await readFile(keyPath, "utf8")).trim();
    } catch {
      console.error("no JSON on stdin and no api-key.json to read");
      process.exit(1);
    }
  }
}
let raw;
try {
  raw = JSON.parse(rawText);
} catch {
  console.error("the input is not JSON");
  process.exit(1);
}
const key = typeof raw?.key === "string" ? raw.key.trim() : typeof raw?.token === "string" ? raw.token.trim() : "";
const accountId = typeof raw?.accountId === "string" ? raw.accountId.trim() : "";
if (!key || !accountId) {
  console.error("the input has no key/token and accountId; run `wix login --api-key` or pass both");
  process.exit(1);
}

const localFingerprint = fingerprint(key);
let response;
try {
  response = await fetch(`${dashboard}/api/ops/wix-cli-api-key`, {
    method: "POST",
    headers: { authorization: `Bearer ${opsToken}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ customerId, key, accountId }),
    signal: AbortSignal.timeout(30_000),
  });
} catch (error) {
  console.error(`set failed: ${error?.name ?? "network error"}`);
  process.exit(1);
}
// Never echo the response body: a misbehaving proxy must not be able to reflect the key.
let answer = {};
try {
  answer = await response.json();
} catch {
  answer = {};
}
if (!response.ok) {
  const code = typeof answer?.error === "string" ? answer.error.slice(0, 80) : "unknown";
  console.error(`set refused (${response.status}): ${code}`);
  process.exit(1);
}
console.log(
  JSON.stringify({
    customerId,
    provider: "wix",
    kind: "cli_api_key",
    status: typeof answer?.status === "string" ? answer.status : null,
    fingerprint: localFingerprint,
    storedFingerprint: typeof answer?.fingerprint === "string" ? answer.fingerprint : null,
  }),
);
