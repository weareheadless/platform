/**
 * The EmDash site's MCP endpoint, one call at a time.
 *
 * Kept in its own module so the connector seam (lib/site-connector.ts) can use it without
 * importing the webmaster, and the webmaster can use the connector without a cycle.
 */

/** A site that stops answering must not hold a turn: the call fails and the turn answers. */
const SITE_CALL_MS = 30_000;

export async function mcp(siteUrl: string, token: string, method: string, params: unknown): Promise<any> {
  const response = await fetch(`${siteUrl}/_emdash/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
    signal: AbortSignal.timeout(SITE_CALL_MS),
    // A redirect is a site answering somewhere else, not a site answering: the credential
    // must not be sent to whatever the redirect names. Followed manually, it fails below.
    redirect: "manual",
  });
  // A non-2xx answer is not a JSON-RPC result even if it carries one: report the status only,
  // never the body, because a failure page can echo the request's headers.
  if (!response.ok) throw new Error(`MCP ${method} → ${response.status}`);
  const raw = await response.text();
  const line = raw.split("\n").find((l) => l.startsWith("data:"));
  const message = JSON.parse(line ? line.slice(5) : raw) as { result?: any; error?: { message: string } };
  if (message.error) throw new Error(`MCP ${method}: ${message.error.message}`);
  return message.result;
}
