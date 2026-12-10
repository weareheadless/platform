import { describe, expect, it } from "vitest";

import { saveOwnerMessage, setProgress, stageText } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * What the chat says while a turn runs.
 *
 * The owner watched her own request sit on "Working on your site" for three minutes and asked why
 * it was slow. Nothing in the turn sleeps — the model thinks — but none of the work was visible.
 * Each tool call now names its work, and the name stays while the model reads the result, which is
 * the whole time it is true.
 */

describe("what a running turn says it is doing", () => {
  it("names the work in the owner's words, not the tool's", () => {
    expect(stageText("code_read")).toBe("Reading your site's own code");
    expect(stageText("code_propose")).toBe("Writing the change up so you can see it");
    expect(stageText("content_update", { collection: "SiteText" })).toBe("Editing the words on your site");
    expect(stageText("photo_search")).toBe("Looking for a photo");
    expect(stageText("record_update")).toBe("Saving that to your business record");
    // An unknown tool still reads like a sentence rather than a function name.
    expect(stageText("something_new")).toBe("Working on it");
    expect(stageText("content_get")).toBe("Looking at your site's content");
    expect(stageText("blog_create", { id: "abc" })).toBe("Opening abc");
  });

  it("writes the stage on the owner's own message, shortened to fit", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
      .run();
    const id = await saveOwnerMessage(database, "site-a", "space the letters out", "owner");

    await setProgress(database, id, "Reading your site's own code");

    const row = sqlite.prepare("SELECT progress FROM chat_messages WHERE id = ?").get(id) as { progress: string | null };
    expect(row.progress).toBe("Reading your site's own code");

    await setProgress(database, id, "x".repeat(400));
    const long = sqlite.prepare("SELECT progress FROM chat_messages WHERE id = ?").get(id) as { progress: string | null };
    expect(long.progress).toHaveLength(120);
  });

  it("says nothing at all when there is no message to write it on", async () => {
    const { database } = testDatabase();
    await expect(setProgress(database, "", "Working on it")).resolves.toBeUndefined();
  });
});
