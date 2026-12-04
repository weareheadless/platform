#!/usr/bin/env node
/**
 * Print a password hash for OPERATOR_PASSWORD_HASH.
 *
 *   npm run hash-password --workspace apps/web -- 'the password'
 *
 * The password is read from argv, never from a file the repo can see, and is printed only as
 * a hash. The plain password goes into the user's hands privately and nowhere else.
 */
import { webcrypto } from "node:crypto";

const ITERATIONS = 100_000; // Workers refuses a higher count; keep this equal to lib/password.ts.

function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

async function main() {
  const password = process.argv[2];
  if (!password || password.length < 16) {
    console.error("Usage: npm run hash-password -- '<password of at least 16 characters>'");
    process.exit(1);
  }
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256);
  console.log(`pbkdf2$${ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`);
}

main();
