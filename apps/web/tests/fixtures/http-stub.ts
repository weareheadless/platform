/**
 * A local HTTP server for client tests.
 *
 * No live service is contacted: the server binds 127.0.0.1 on an ephemeral port and answers
 * with bodies recorded from the deployed contracts. Every request is kept so a test can assert
 * both what was asked and what was never asked (a publish, an approve, a second generation).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type StubRequest = {
  method: string;
  pathname: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody: string;
};

export type StubReply = {
  status?: number;
  json?: unknown;
  text?: string;
  delayMs?: number;
  headers?: Record<string, string>;
};

export type Stub = {
  url: string;
  requests: StubRequest[];
  /** Paths requested, in order. */
  paths: () => string[];
  close: () => Promise<void>;
};

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function startStub(
  handler: (request: StubRequest) => StubReply | Promise<StubReply>,
): Promise<Stub> {
  const requests: StubRequest[] = [];
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const rawBody = await readBody(request);
    let body: unknown = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = null;
    }
    const url = new URL(request.url ?? "/", "http://stub.invalid");
    const received: StubRequest = {
      method: request.method ?? "GET",
      pathname: url.pathname,
      query: url.searchParams,
      headers: request.headers,
      body,
      rawBody,
    };
    requests.push(received);
    try {
      const reply = await handler(received);
      if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
      if (response.destroyed) return;
      response.writeHead(reply.status ?? 200, {
        "content-type": reply.text !== undefined ? "text/plain" : "application/json",
        ...(reply.headers ?? {}),
      });
      response.end(reply.text !== undefined ? reply.text : JSON.stringify(reply.json ?? {}));
    } catch {
      if (!response.destroyed) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "stub failed" }));
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the stub did not bind a port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    paths: () => requests.map((request) => request.pathname),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
