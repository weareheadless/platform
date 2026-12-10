import { describe, expect, it } from "vitest";

import { frameIdentity, holdFrame } from "@/components/site-frame";

/**
 * What may move the iframe.
 *
 * A running turn polls every three seconds and every poll re-mints the frame's access token, so
 * the URL string changes while the document has not. The frame holds the URL it was given for an
 * identity and React sets the iframe's src from it, so a change of the held URL is a navigation.
 * These are the two questions that decide the behaviour: does a poll move it, and does a new
 * prepared change.
 */

type Held = { identity: string; src: string };

const ORIGIN = "https://www.example.com";

/** One render: the identity the props imply, and the URL the frame would mint for them. */
function step(
  held: Held,
  state: { showing: boolean; revision: string | null; origin?: string; version: string; src: string },
): { held: Held; navigated: boolean } {
  const identity = frameIdentity(state.showing, state.revision, state.origin ?? ORIGIN, state.version);
  const next = holdFrame(held, { identity, src: state.src });
  return { held: next, navigated: next !== held };
}

const change = (revision: string, token: string, version = "pub-1") => ({
  showing: true,
  revision,
  version,
  src: `/c/tenant-a/preview/p1/frame?k=${token}`,
});

describe("what moves the design window", () => {
  it("does not move on ten status polls whose only change is a re-minted token", () => {
    // Mounted on one prepared change.
    let held: Held = { identity: frameIdentity(true, "p1:12:00", ORIGIN, "pub-1"), src: change("p1:12:00", "token-0").src };
    let navigations = 0;
    for (let i = 1; i <= 10; i += 1) {
      // Each poll re-mints the token; the document it draws is the same one.
      const result = step(held, change("p1:12:00", `token-${i}`));
      if (result.navigated) navigations += 1;
      held = result.held;
    }
    expect(navigations).toBe(0);
    // The credential the window opened with is still the one it holds: a refresh is not a navigation.
    expect(held.src).toContain("token-0");
  });

  it("moves exactly once when a genuinely new prepared change arrives, not again on its polls", () => {
    let held: Held = { identity: frameIdentity(true, "p1:12:00", ORIGIN, "pub-1"), src: change("p1:12:00", "token-0").src };
    // The next revision is prepared and recorded under its own identity.
    const arrived = step(held, change("p2:12:03", "token-new"));
    expect(arrived.navigated).toBe(true);
    expect(arrived.held.src).toContain("token-new");
    held = arrived.held;
    // Then it is polled with re-minted tokens: no further move.
    let extra = 0;
    for (let i = 0; i < 10; i += 1) {
      const result = step(held, change("p2:12:03", `token-${i}`));
      if (result.navigated) extra += 1;
      held = result.held;
    }
    expect(extra).toBe(0);
  });

  it("does not move when a message count changes and nothing new was prepared", () => {
    // A turn asked a question and changed no code: same prepared change, same live generation.
    let held: Held = { identity: frameIdentity(true, "p1:12:00", ORIGIN, "pub-1"), src: change("p1:12:00", "token-0").src };
    const answered = step(held, change("p1:12:00", "token-1")); // a reply landed; the change is the same
    expect(answered.navigated).toBe(false);
    held = answered.held;
    expect(step(held, change("p1:12:00", "token-2")).navigated).toBe(false);
  });

  it("reloads the live site only when the site it shows changes, never on chat progress", () => {
    const liveSrc = (token: string, generation: string) => `${ORIGIN}/?v=${generation}&k=${token}`;
    let held: Held = { identity: frameIdentity(false, null, ORIGIN, "pub-1"), src: liveSrc("token-0", "pub-1") };
    let navigations = 0;
    // Polls with a re-minted token and a changing message count (the version no longer carries it).
    for (let i = 1; i <= 10; i += 1) {
      const result = step(held, { showing: false, revision: null, version: "pub-1", src: liveSrc(`token-${i}`, "pub-1") });
      if (result.navigated) navigations += 1;
      held = result.held;
    }
    expect(navigations).toBe(0);
    // A publish is a new site: that is one load.
    const published = step(held, { showing: false, revision: null, version: "pub-2", src: liveSrc("token-x", "pub-2") });
    expect(published.navigated).toBe(true);
  });

  it("keeps the identity of a prepared change through anything that is not that change", () => {
    // The same change: whatever the token, the message count or the live generation.
    expect(frameIdentity(true, "p1:12:00", ORIGIN, "pub-1")).toBe(frameIdentity(true, "p1:12:00", ORIGIN, "pub-9"));
    // A different prepared change is a different document.
    expect(frameIdentity(true, "p1:12:00", ORIGIN, "pub-1")).not.toBe(frameIdentity(true, "p2:12:03", ORIGIN, "pub-1"));
    // Showing a change and showing the live site are different documents.
    expect(frameIdentity(true, "p1:12:00", ORIGIN, "pub-1")).not.toBe(frameIdentity(false, null, ORIGIN, "pub-1"));
  });
});
