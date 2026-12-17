import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("../scripts/set-wix-cli-api-key.mjs", import.meta.url));
const CLI_KEY = "wix-cli-api-key-from-file-0123456789";
const ACCOUNT_ID = "11111111-2222-4333-8444-555555555555";
const USER_ID = "22222222-2222-4333-8444-555555555555";

const servers: Array<{ close: (callback?: () => void) => void }> = [];
const dirs: string[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function listen(onBody: (body: Record<string, unknown>, auth: string, path: string) => void): Promise<number> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      onBody(body, String(request.headers.authorization ?? ""), String(request.url ?? ""));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ customerId: "cust-1", provider: "wix", kind: "cli_api_key", status: "active", fingerprint: "0123456789abcdef" }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

describe("set-wix-cli-api-key.mjs", () => {
  it("reads api-key.json in-script, sends only key and accountId and prints fingerprints only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wix-cli-set-"));
    dirs.push(dir);
    const keyPath = join(dir, "api-key.json");
    writeFileSync(keyPath, JSON.stringify({ token: CLI_KEY, accountId: ACCOUNT_ID, userInfo: { userId: USER_ID, email: "owner@example.test" } }));
    let receivedBody: Record<string, unknown> | null = null;
    let receivedAuth = "";
    let receivedPath = "";
    const port = await listen((body, auth, path) => {
      receivedBody = body;
      receivedAuth = auth;
      receivedPath = path;
    });
    const { stdout, stderr } = await run(process.execPath, [SCRIPT], {
      env: {
        ...process.env,
        CUSTOMER_ID: "cust-1",
        OPS_TOKEN: "ops-token-fixture",
        DASHBOARD_URL: `http://127.0.0.1:${port}`,
        WIX_API_KEY_PATH: keyPath,
      },
      timeout: 20_000,
    });
    expect(stderr).toBe("");
    expect(receivedPath).toBe("/api/ops/wix-cli-api-key");
    expect(receivedAuth).toBe("Bearer ops-token-fixture");
    expect(receivedBody).toEqual({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID });
    const printed = JSON.parse(stdout) as Record<string, unknown>;
    expect(printed).toEqual({
      customerId: "cust-1",
      provider: "wix",
      kind: "cli_api_key",
      status: "active",
      fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
      storedFingerprint: "0123456789abcdef",
    });
    expect(stdout).not.toContain(CLI_KEY);
    expect(stdout).not.toContain(ACCOUNT_ID);
    expect(stdout).not.toContain(USER_ID);
  });

  it("accepts {key, accountId} from stdin", async () => {
    let receivedBody: Record<string, unknown> | null = null;
    const port = await listen((body) => {
      receivedBody = body;
    });
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [SCRIPT], {
        env: {
          ...process.env,
          CUSTOMER_ID: "cust-1",
          OPS_TOKEN: "ops-token-fixture",
          DASHBOARD_URL: `http://127.0.0.1:${port}`,
        },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += String(chunk)));
      child.stderr.on("data", (chunk) => (err += String(chunk)));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err}`))));
      child.stdin.end(JSON.stringify({ key: CLI_KEY, accountId: ACCOUNT_ID }));
    });
    expect(receivedBody).toEqual({ customerId: "cust-1", key: CLI_KEY, accountId: ACCOUNT_ID });
    expect(stdout).not.toContain(CLI_KEY);
  });
});
