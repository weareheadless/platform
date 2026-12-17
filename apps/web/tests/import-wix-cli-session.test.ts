import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("../scripts/import-wix-cli-session.mjs", import.meta.url));
const REFRESH = "wix-cli-refresh-token-from-account-file-0123456789";
const USER_ID = "11111111-2222-4333-8444-555555555555";

const servers: Array<{ close: (callback?: () => void) => void }> = [];
const dirs: string[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("import-wix-cli-session.mjs", () => {
  it("reads account.json in-script, sends only refreshToken and userInfo, and prints fingerprints only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wix-cli-import-"));
    dirs.push(dir);
    const accountPath = join(dir, "account.json");
    writeFileSync(
      accountPath,
      JSON.stringify({
        accessToken: "local-access-token-not-sent-0123456789",
        refreshToken: REFRESH,
        expiresIn: 14400,
        issuedAt: 1,
        userInfo: { userId: USER_ID, email: "owner@example.test" },
        siteTokens: { "site-1": "local-site-token-not-sent-0123456789" },
      }),
    );
    let receivedBody: Record<string, unknown> | null = null;
    let receivedAuth = "";
    let receivedPath = "";
    const server = createServer((request, response) => {
      receivedAuth = String(request.headers.authorization ?? "");
      receivedPath = String(request.url ?? "");
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ customerId: "cust-1", provider: "wix", kind: "cli_session", fingerprint: "0123456789abcdef" }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const { stdout, stderr } = await run(process.execPath, [SCRIPT], {
      env: {
        ...process.env,
        CUSTOMER_ID: "cust-1",
        OPS_TOKEN: "ops-token-fixture",
        DASHBOARD_URL: `http://127.0.0.1:${port}`,
        WIX_ACCOUNT_PATH: accountPath,
      },
      timeout: 20_000,
    });
    expect(stderr).toBe("");
    expect(receivedPath).toBe("/api/ops/wix-cli-session");
    expect(receivedAuth).toBe("Bearer ops-token-fixture");
    expect(receivedBody).toEqual({
      customerId: "cust-1",
      refreshToken: REFRESH,
      userInfo: { userId: USER_ID, email: "owner@example.test" },
    });
    expect(JSON.stringify(receivedBody)).not.toContain("local-access-token");
    expect(JSON.stringify(receivedBody)).not.toContain("local-site-token");
    const printed = JSON.parse(stdout) as Record<string, unknown>;
    expect(printed).toEqual({
      customerId: "cust-1",
      provider: "wix",
      kind: "cli_session",
      fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
      storedFingerprint: "0123456789abcdef",
    });
    expect(stdout).not.toContain(REFRESH);
    expect(stdout).not.toContain(USER_ID);
    expect(stderr).not.toContain(REFRESH);
  });
});
