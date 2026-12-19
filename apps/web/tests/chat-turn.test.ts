import { describe, expect, it } from "vitest";

import { pendingChatTurn, saveOwnerMessage } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A chat turn is answered by a queue job, not by the request the composer made.
 *
 * The request stores the owner's words and hands the job a message id; the job runs one turn for
 * one message. The rule that has to hold is that a message is answered once: a queue retries
 * after a failure, and the turn may have stored its answer before the connection dropped.
 */

function ready() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
    .run();
  return { database, sqlite };
}

describe("a chat turn on the queue", () => {
  it("finds the stored message a queued turn still has to answer", async () => {
    const { database } = ready();
    const id = await saveOwnerMessage(database, "site-a", "make the hero warmer", "owner");
    await expect(pendingChatTurn(database, "site-a", id)).resolves.toBe("make the hero warmer");
  });

  it("leaves an already answered message alone, so a retry does not run the turn again", async () => {
    const { database, sqlite } = ready();
    const id = await saveOwnerMessage(database, "site-a", "make the hero warmer", "owner");
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, created_at) VALUES ('answer-1', 'site-a', 'assistant', 'Done', ?)")
      .run(new Date(Date.now() + 1_000).toISOString());
    await expect(pendingChatTurn(database, "site-a", id)).resolves.toBeNull();
  });

  it("refuses a message that is not this site's, or is not an owner message", async () => {
    const { database, sqlite } = ready();
    const id = await saveOwnerMessage(database, "site-a", "make the hero warmer", "owner");
    await expect(pendingChatTurn(database, "another-site", id)).resolves.toBeNull();
    await expect(pendingChatTurn(database, "site-a", "missing")).resolves.toBeNull();
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body) VALUES ('assistant-1', 'site-a', 'assistant', 'Hello')")
      .run();
    await expect(pendingChatTurn(database, "site-a", "assistant-1")).resolves.toBeNull();
  });
});
