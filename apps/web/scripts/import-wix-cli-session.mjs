#!/usr/bin/env node
/**
 * Import the Wix CLI account session this box uses into a tenant's sealed credential store.
 *
 * Reads ~/.wix/auth/account.json in this script and sends only { refreshToken, userInfo } in the
 * request body to POST /api/ops/wix-cli-session. It never prints the token, the userInfo or the
 * file's contents: stdout carries names and sha256 fingerprints only.
 *
 *   CUSTOMER_ID=cust_… OPS_TOKEN=… node apps/web/scripts/import-wix-cli-session.mjs
 *
 * Optional: DASHBOARD_URL (default https://app.weareheadless.com), WIX_ACCOUNT_PATH.
 * The ops token is read from the environment, never argv.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const customerId = (process.env.CUSTOMER_ID ?? "").trim();
const opsToken = (process.env.OPS_TOKEN ?? "").trim();
const dashboard = (process.env.DASHBOARD_URL ?? "https://app.weareheadless.com").replace(/\/+$/, "");
const accountPath = process.env.WIX_ACCOUNT_PATH?.trim() || join(homedir(), ".wix", "auth", "account.json");

if (!customerId || !opsToken) {
  console.error("CUSTOMER_ID and OPS_TOKEN are required");
  process.exit(2);
}

const fingerprint = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 16);

const raw = JSON.parse(await readFile(accountPath, "utf8"));
const refreshToken = typeof raw?.refreshToken === "string" ? raw.refreshToken.trim() : "";
const userInfo = raw?.userInfo && typeof raw.userInfo === "object" ? raw.userInfo : null;
if (!refreshToken || !userInfo) {
  console.error("the account file has no refreshToken/userInfo; run `wix login` first");
  process.exit(1);
}

const localFingerprint = fingerprint(refreshToken);
let response;
try {
  response = await fetch(`${dashboard}/api/ops/wix-cli-session`, {
    method: "POST",
    headers: { authorization: `Bearer ${opsToken}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      customerId,
      refreshToken,
      userInfo: { userId: userInfo.userId, email: userInfo.email },
    }),
    signal: AbortSignal.timeout(30_000),
  });
} catch (error) {
  console.error(`import failed: ${error?.name ?? "network error"}`);
  process.exit(1);
}
// Never echo the response body: a misbehaving proxy must not be able to reflect the token.
let answer = {};
try {
  answer = await response.json();
} catch {
  answer = {};
}
if (!response.ok) {
  const code = typeof answer?.error === "string" ? answer.error.slice(0, 80) : "unknown";
  console.error(`import refused (${response.status}): ${code}`);
  process.exit(1);
}
console.log(
  JSON.stringify({
    customerId,
    provider: "wix",
    kind: "cli_session",
    fingerprint: localFingerprint,
    storedFingerprint: typeof answer?.fingerprint === "string" ? answer.fingerprint : null,
  }),
);
