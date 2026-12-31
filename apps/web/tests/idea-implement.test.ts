import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkBrief } from "@platform/contracts/brief";
import type { SiteContext } from "@/lib/crawlseo";

const mocks = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  checkIdea: vi.fn(),
  settleChange: vi.fn(),
  webmasterTurn: vi.fn(),
  answerIfUnanswered: vi.fn(async () => true),
  askOwner: vi.fn(async () => "assistant-message"),
  readBrief: vi.fn(),
  listOpportunities: vi.fn(),
  readSiteContext: vi.fn<(siteId: string) => Promise<SiteContext | null>>(),
  redirects: [] as string[],
  revalidated: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    mocks.redirects.push(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => mocks.revalidated.push(path) }));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer" }) }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => mocks.database,
}));
vi.mock("@/lib/crawlseo", () => ({ readBrief: mocks.readBrief, readSiteContext: mocks.readSiteContext, listOpportunities: mocks.listOpportunities }));
vi.mock("@/lib/idea-implement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/idea-implement")>()),
  checkIdea: mocks.checkIdea,
}));
vi.mock("@/lib/autopilot-settle", () => ({ settleChange: mocks.settleChange }));
vi.mock("@/lib/webmaster", () => ({
  webmasterTurn: mocks.webmasterTurn,
  answerIfUnanswered: mocks.answerIfUnanswered,
  askOwner: mocks.askOwner,
}));

import {
  IdeaCheckFailed,
  businessLines,
  chooseIdea,
  parseCheck,
  parseVerification,
  proposalLines,
  questionFor,
  ungrounded,
} from "../src/lib/idea-implement";
import { readSiteForPage } from "../src/lib/sites";
import { runFor } from "../src/lib/autopilot-lane";
import { implementIdeaAction } from "../src/app/c/[customerId]/opportunities/implement-action";
import { seedCrawlseo, seedTenant, testDatabase } from "./fixtures/fake-d1";

const brief: WorkBrief = {
  schemaVersion: "1.0",
  opportunityId: "op",
  title: "Explain the managed hosting offer",
  summary: "The page names hosting but never says what it covers.",
  status: "detected",
  pageUrl: "https://example.test/",
  newPage: false,
  queries: [],
  action: "Add a short block stating what managed hosting includes.",
  successMeasure: "The block is on the page.",
  rationale: null,
  targetPages: null,
  pageQueries: [{ query: "managed hosting", impressions: 40, clicks: 1, position: 12 }],
  pageQueryCount: 1,
  pageQueryWindowDays: 28,
  executions: [],
};

describe("the autopilot's check", () => {
  it("reads a decision, its instruction and the words it rests on", () => {
    expect(
      parseCheck(
        '{"verdict":"accept","reason":"It fits.","instruction":"Please add a short block about hosting.","sources":["Managed hosting on Cloudflare"]}',
      ),
    ).toEqual({
      verdict: "accept",
      reason: "It fits.",
      instruction: "Please add a short block about hosting.",
      question: null,
      sources: ["Managed hosting on Cloudflare"],
    });
  });

  it("refuses an instruction that names no words it rests on", () => {
    expect(() => parseCheck('{"verdict":"accept","reason":"It fits.","instruction":"Add a hosting block."}')).toThrow(IdeaCheckFailed);
  });

  it("reads a refusal, which carries no instruction", () => {
    expect(parseCheck('{"verdict":"refuse","reason":"The page already says it.","instruction":"Please add it"}')).toEqual({
      verdict: "refuse",
      reason: "The page already says it.",
      instruction: null,
      question: null,
      sources: [],
    });
  });

  it("reads a hold, which carries the one question the owner must answer", () => {
    const held = parseCheck(
      '{"verdict":"hold","reason":"The site never says what the hosting covers.","instruction":"","question":"What does your managed hosting include?"}',
    );
    expect(held).toEqual({
      verdict: "hold",
      reason: "The site never says what the hosting covers.",
      instruction: null,
      question: "What does your managed hosting include?",
      sources: [],
    });
    // The model sometimes writes the question as the reason; that is still a question.
    expect(parseCheck('{"verdict":"hold","reason":"What does the hosting include?"}').question).toBe("What does the hosting include?");
    // A hold that asks nothing is useless, and is a failure rather than a silent skip.
    expect(() => parseCheck('{"verdict":"hold","reason":"I am not sure."}')).toThrow(IdeaCheckFailed);
  });

  it("strips a code fence the model added", () => {
    const answer = '```json\n{"verdict":"adapt","reason":"Too vague.","instruction":"Say what it costs.","sources":["$39 a month"]}\n```';
    expect(parseCheck(answer).verdict).toBe("adapt");
  });

  it("fails rather than guessing when the answer is not a decision", () => {
    for (const answer of [
      "",
      "not json",
      "{}",
      '{"verdict":"maybe","reason":"x","instruction":"y"}',
      '{"verdict":"accept","reason":"x"}',
      "[]",
      '"accept"',
    ]) {
      expect(() => parseCheck(answer)).toThrow(IdeaCheckFailed);
    }
  });

  it("knows a quote the facts or the site do not contain", () => {
    const known = "What you offer: Managed hosting on Cloudflare, included in every plan: not sold separately, no price of its own.\n\nAbout us. We build sites.";
    expect(ungrounded(["Managed hosting on Cloudflare"], known)).toEqual([]);
    // A quote survives case, spacing and quotation marks.
    expect(ungrounded(["  “managed   HOSTING on cloudflare” "], known)).toEqual([]);
    // A promise nobody wrote is not in the haystack, however plausible it is.
    expect(ungrounded(["uptime monitoring", "managed hosting"], known)).toEqual(["uptime monitoring"]);
  });

  it("asks the owner about a claim nobody made, in the words it tried to use", () => {
    expect(questionFor(["uptime monitoring"])).toBe(
      'Your site and what we know about your business don\'t say "uptime monitoring". Is it true? If it is, tell me and I\'ll write it.',
    );
    expect(questionFor(["uptime", "backups"])).toContain('"uptime", "backups"');
  });

  it("names the business facts the check reads, and says when there are none", () => {
    expect(businessLines(null)).toEqual(["Nothing is recorded about this business yet."]);
    const lines = businessLines({
      siteId: "s",
      domain: "example.test",
      language: "en",
      country: null,
      audience: "Owners of small shops",
      topics: ["hosting", "speed"],
      services: ["Managed hosting"],
      competitors: ["rival.test"],
      brandVoice: "Plain and direct",
      updatedAt: null,
    });
    expect(lines.join("\n")).toContain("Who you're talking to: Owners of small shops");
    expect(lines.join("\n")).toContain("What you offer: Managed hosting");
    expect(lines.join("\n")).toContain("How you sound: Plain and direct");
  });

  it("passes the proposal on in the engine's own words, including what the page is seen for", () => {
    const lines = proposalLines(brief);
    expect(lines).toContain("- What to change: Add a short block stating what managed hosting includes.");
    expect(lines.join("\n")).toContain('"managed hosting" (40 impressions)');
    expect(proposalLines({ ...brief, newPage: true }).join("\n")).toContain("It asks for a new page.");
  });

  it("carries an accepted monthly initiative's outcome, pages, rules and attached cards", () => {
    const lines = proposalLines({
      ...brief,
      initiativeId: "init-1",
      status: "accepted",
      outcome: "Every buyer page says where the property is and what it costs.",
      pages: ["/guides/playa", "/buy/"],
      doneWhen: "Each page answers its own question first.",
      reviewDate: "2027-01-15T00:00:00.000Z",
      editorialRules: ["Write in the owner's voice.", "Give answers, not homework."],
      attachedCards: [{ id: "card-1", title: "Explain the deposit" }],
    }).join("\n");
    expect(lines).toContain("Outcome: Every buyer page says where the property is and what it costs.");
    expect(lines).toContain("Pages in this initiative: /guides/playa, /buy/");
    expect(lines).toContain("Done when: Each page answers its own question first.");
    expect(lines).toContain("Review date: 2027-01-15T00:00:00.000Z");
    expect(lines).toContain("Editorial rules: Write in the owner's voice. | Give answers, not homework.");
    expect(lines).toContain("Attached cards: card-1: Explain the deposit");
  });

  it("reads the second look: done carries no correction", () => {
    expect(parseVerification('{"verdict":"done","reason":"The line is under the plans.","correction":""}')).toEqual({
      verdict: "done",
      reason: "The line is under the plans.",
      correction: null,
      sources: [],
    });
  });

  it("reads a wrong result and the correction it asks for", () => {
    expect(
      parseVerification(
        '{"verdict":"wrong","reason":"It promises uptime monitoring, which nobody told it.","correction":"Remove the words about uptime monitoring; say only that hosting is included in every plan.","sources":["included in every plan"]}',
      ),
    ).toEqual({
      verdict: "wrong",
      reason: "It promises uptime monitoring, which nobody told it.",
      correction: "Remove the words about uptime monitoring; say only that hosting is included in every plan.",
      sources: ["included in every plan"],
    });
  });

  it("fails rather than guessing when the second look does not decide", () => {
    for (const answer of ["", "not json", "{}", '{"verdict":"maybe"}', '{"verdict":"wrong"}']) {
      expect(() => parseVerification(answer)).toThrow(IdeaCheckFailed);
    }
    // A wrong result with no correction is a real answer: the owner is asked instead of a
    // correction being invented, so it must not fail.
    expect(parseVerification('{"verdict":"wrong","reason":"It is not there."}').correction).toBeNull();
  });

  it("takes the first ready idea it has not decided recently, in the board's order", () => {
    const rows = [
      { id: "not-ready", decisionReady: false },
      { id: "done", decisionReady: true },
      { id: "next", decisionReady: true },
    ];
    expect(chooseIdea(rows, new Set(["done"]))?.id).toBe("next");
    expect(chooseIdea(rows, new Set(["done", "next"]))).toBeNull();
    expect(chooseIdea([], new Set())).toBeNull();
  });
});

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

function addSite(
  sqlite: Sqlite,
  site: { id: string; url: string; domain?: string | null; createdAt: string; status?: "ready" | "creating" | "failed" },
): void {
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, domain, provider, created_at, updated_at) VALUES (?, 'tenant-a', ?, ?, ?, ?, 'emdash', ?, ?)",
    )
    .run(site.id, site.id, site.url, site.status ?? "ready", site.domain ?? null, site.createdAt, site.createdAt);
}

function siteWorld(sites: Parameters<typeof addSite>[1][]): { database: import("@/lib/d1").D1Database; sqlite: Sqlite } {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  for (const site of sites) addSite(sqlite, site);
  return { database, sqlite };
}

describe("which site serves an idea's page", () => {
  const sites = [
    { id: "site-old", url: "https://old.example.test", createdAt: "2026-01-01T00:00:00Z" },
    { id: "site-new", url: "https://new.example.test", domain: "custom.example.test", createdAt: "2026-02-01T00:00:00Z" },
  ];

  it("returns the account's site whose host matches the page URL", async () => {
    const { database } = siteWorld(sites);
    expect((await readSiteForPage(database, "tenant-a", "https://old.example.test/pricing"))?.id).toBe("site-old");
    expect((await readSiteForPage(database, "tenant-a", "https://custom.example.test/about"))?.id).toBe("site-new");
    expect((await readSiteForPage(database, "tenant-a", "https://NEW.example.test/"))?.id).toBe("site-new");
  });

  it("returns null when the host matches no site, even though the account has a newest site", async () => {
    const { database } = siteWorld(sites);
    await expect(readSiteForPage(database, "tenant-a", "https://someone-else.example.test/pricing")).resolves.toBeNull();
  });

  it("returns null when a custom domain and a sibling's platform address match the same host", async () => {
    const { database } = siteWorld([
      ...sites,
      { id: "site-duplicate", url: "https://custom.example.test", createdAt: "2026-03-01T00:00:00Z", status: "failed" },
    ]);
    await expect(readSiteForPage(database, "tenant-a", "https://custom.example.test/about")).resolves.toBeNull();
  });

  it("returns null for a missing or malformed page URL instead of guessing another site", async () => {
    const { database } = siteWorld(sites);
    for (const pageUrl of [null, undefined, "", "not a url", "://bad", "ftp://old.example.test", "https://name@old.example.test"]) {
      await expect(readSiteForPage(database, "tenant-a", pageUrl)).resolves.toBeNull();
    }
  });
});

describe("implementing an idea on the site that serves it", () => {
  async function runAction(expectedSiteId = "site-own", returnValues: string[] = []): Promise<string> {
    try {
      await implementIdeaAction("tenant-a", "op", expectedSiteId, returnValues);
      return "";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("NEXT_REDIRECT:")) return message.slice("NEXT_REDIRECT:".length);
      throw error;
    }
  }

  function briefFor(pageUrl: string | null): WorkBrief {
    return {
      ...brief,
      pageUrl,
      action: "Add a short block stating what managed hosting includes.",
      successMeasure: "The block is on the page.",
    };
  }

  const acceptedCheck = {
    verdict: "accept" as const,
    reason: "It fits.",
    instruction: "Add a short block about hosting.",
    question: null,
    sources: ["Managed hosting on Cloudflare"],
    model: "fixture-model",
    read: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redirects.length = 0;
    mocks.revalidated.length = 0;
    mocks.database = null as unknown as import("@/lib/d1").D1Database;
    mocks.answerIfUnanswered.mockResolvedValue(true);
    mocks.askOwner.mockResolvedValue("assistant-message");
    mocks.readSiteContext.mockResolvedValue(null);
    mocks.readBrief.mockResolvedValue(briefFor("https://ideas.example.test/pricing"));
    mocks.listOpportunities.mockResolvedValue({ items: [{ id: "op", title: brief.title, decisionReady: true }] });
    mocks.settleChange.mockResolvedValue({ state: "verified", reason: "The block is there.", corrections: 0, instruction: acceptedCheck.instruction });
  });

  it("does not start a run when the rendered destination no longer matches any owned website", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://own.example.test", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mocks.database = database;
    mocks.readBrief.mockResolvedValue(briefFor("https://other.example.test/pricing"));

    const redirected = await runAction("site-own", ["site-own"]);

    expect(redirected).toBe("/c/tenant-a/opportunities/op?notice=no-site&marketingSite=site-own");
    expect(mocks.readSiteContext).not.toHaveBeenCalled();
    expect(mocks.checkIdea).not.toHaveBeenCalled();
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.settleChange).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM idea_runs").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT status FROM sites WHERE id = 'site-own'").get()).toEqual({ status: "ready" });
  });

  it("rejects a destination changed to a sibling before any check or write", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://own.example.test", createdAt: "2026-01-01T00:00:00Z" },
      { id: "site-sibling", url: "https://ideas.example.test", createdAt: "2026-02-01T00:00:00Z" },
    ]);
    mocks.database = database;
    seedCrawlseo(sqlite, "tenant-a", ["site-own", "site-sibling"]);

    await expect(runAction("site-own", ["site-own"])).resolves.toBe(
      "/c/tenant-a/opportunities/op?notice=destination-changed&marketingSite=site-own",
    );
    expect(mocks.readSiteContext).not.toHaveBeenCalled();
    expect(mocks.checkIdea).not.toHaveBeenCalled();
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.askOwner).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM idea_runs").get()).toEqual({ n: 0 });
  });

  it.each([
    ["missing pin", "", []],
    ["different return site", "site-own", ["site-sibling"]],
    ["repeated return site", "site-own", ["site-own", "site-own"]],
  ] as const)("rejects a submission with %s before even reading the brief", async (_name, expectedSiteId, values) => {
    const redirect = await runAction(expectedSiteId, [...values]);
    expect(redirect).toContain("?notice=destination-changed");
    expect(mocks.readBrief).not.toHaveBeenCalled();
    expect(mocks.checkIdea).not.toHaveBeenCalled();
  });

  it.each([{ registered: [] }, { registered: ["site-sibling"] }])("omits context without an exact registration (registered: $registered)", async ({ registered }) => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
      { id: "site-sibling", url: "https://sibling.example.test", createdAt: "2026-02-01T00:00:00Z" },
    ]);
    mocks.database = database;
    seedCrawlseo(sqlite, "tenant-a", registered);
    mocks.checkIdea.mockResolvedValue({ ...acceptedCheck, verdict: "refuse", instruction: null });

    await expect(runAction()).resolves.toContain("?notice=refused");
    expect(mocks.readSiteContext).not.toHaveBeenCalled();
    expect(mocks.checkIdea).toHaveBeenCalledWith(expect.objectContaining({
      context: null,
      site: expect.objectContaining({ id: "site-own" }),
    }));
  });

  it.each(["accept", "hold"])("stops the %s result if the destination becomes ambiguous during review", async verdict => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mocks.database = database;
    mocks.checkIdea.mockImplementationOnce(async () => {
      addSite(sqlite, { id: "other", url: "https://other.example.test", domain: "ideas.example.test", createdAt: "2026-02-01T00:00:00Z" });
      return { ...acceptedCheck, verdict };
    });
    expect(await runAction()).toContain("notice=destination-changed");
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.askOwner).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM idea_runs").get()).toEqual({ n: 0 });
  });

  it("records a hold and asks only the selected website, without opening an editor turn", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
      { id: "other", url: "https://other.example.test", createdAt: "2026-02-01T00:00:00Z" },
    ]);
    mocks.database = database;
    const question = "Is this service available now?";
    mocks.checkIdea.mockResolvedValueOnce({ ...acceptedCheck, verdict: "hold", question, instruction: null });
    expect(await runAction("site-own", ["site-own"])).toContain("notice=needs-you&marketingSite=site-own");
    expect(sqlite.prepare("SELECT site_id, verdict, question FROM idea_runs").all()).toEqual([
      { site_id: "site-own", verdict: "held", question },
    ]);
    expect(mocks.askOwner).toHaveBeenCalledExactlyOnceWith(database, "site-own", expect.stringContaining(question));
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.settleChange).not.toHaveBeenCalled();
  });

  it("keeps Automation holds paused across chat and expiry until explicit review", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
      { id: "other", url: "https://other.example.test", createdAt: "2026-02-01T00:00:00Z" },
    ]);
    mocks.database = database;
    seedCrawlseo(sqlite, "tenant-a", ["other"]);
    const question = "Which hours apply?";
    mocks.checkIdea.mockResolvedValueOnce({ ...acceptedCheck, verdict: "hold", question, instruction: null });
    expect(await runFor("tenant-a", undefined, false)).toMatchObject({ state: "held", question });
    expect(mocks.readSiteContext).not.toHaveBeenCalled();
    expect(mocks.askOwner).toHaveBeenCalledExactlyOnceWith(database, "site-own", expect.stringContaining(question));
    for (const id of ["other", "site-own"]) {
      sqlite.prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?, ?, 'user', 'hello', 'owner', '2099-01-01T00:00:00Z')").run(id, id);
      expect(await runFor("tenant-a", undefined, false)).toMatchObject({ state: "idle" });
    }
    sqlite.exec("UPDATE idea_runs SET created_at = '2000-01-01T00:00:00Z'");
    expect(await runFor("tenant-a", "op", false)).toMatchObject({ state: "idle" });
    expect(mocks.checkIdea).toHaveBeenCalledTimes(1);
    mocks.checkIdea.mockResolvedValueOnce({ ...acceptedCheck, verdict: "refuse", instruction: null });
    expect(await runAction()).toContain("notice=refused");
    expect(mocks.checkIdea).toHaveBeenCalledTimes(2);
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
  });

  it("withholds Automation decisions when a website moves during review", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mocks.database = database;
    mocks.checkIdea.mockImplementationOnce(async () => {
      sqlite.exec("UPDATE sites SET domain = 'new.example.test' WHERE id = 'site-own'");
      return acceptedCheck;
    });
    expect(await runFor("tenant-a", undefined, false)).toMatchObject({ state: "no-site" });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM idea_runs").get()).toEqual({ n: 0 });
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.askOwner).not.toHaveBeenCalled();
  });

  it("reports a draft left for the owner as awaiting approval instead of failed", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
      { id: "site-sibling", url: "https://sibling.example.test", createdAt: "2026-02-01T00:00:00Z" },
    ]);
    mocks.database = database;
    seedCrawlseo(sqlite, "tenant-a", ["site-own", "site-sibling"]);
    const context = {
      siteId: "platform:tenant-a:site-own", domain: "ideas.example.test", language: "en",
      country: null, audience: null, topics: null, services: null, competitors: null, brandVoice: null, updatedAt: null,
    };
    mocks.readSiteContext.mockResolvedValue(context);
    mocks.checkIdea.mockResolvedValue(acceptedCheck);
    mocks.webmasterTurn.mockImplementation(async () => {
      const now = new Date().toISOString();
      sqlite
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('asked-1', 'site-own', 'user', ?, NULL, 'owner', ?, NULL)")
        .run(acceptedCheck.instruction, now);
      const cards = JSON.stringify([
        {
          collection: "pages",
          id: "home",
          title: "Home",
          previewUrl: null,
          status: "draft",
          href: "/c/tenant-a/site/site-own/cms",
          kind: "draft",
        },
      ]);
      sqlite
        .prepare(
          "INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('answer-1', 'site-own', 'assistant', 'Your draft is ready to publish in Content.', ?, 'owner', ?, NULL)",
        )
        .run(cards, now);
    });

    const redirected = await runAction("site-own", ["site-own"]);

    expect(redirected).toBe("/c/tenant-a/opportunities/op?notice=awaiting-approval&marketingSite=site-own");
    expect(mocks.readSiteContext).toHaveBeenCalledExactlyOnceWith("platform:tenant-a:site-own");
    expect(mocks.checkIdea).toHaveBeenCalledWith(expect.objectContaining({ context }));
    expect(mocks.webmasterTurn).toHaveBeenCalledWith(database, expect.objectContaining({ id: "site-own" }), acceptedCheck.instruction, "owner");
    expect(mocks.settleChange).not.toHaveBeenCalled();
    const run = sqlite.prepare("SELECT verdict, status, message_id FROM idea_runs").get() as {
      verdict: string;
      status: string | null;
      message_id: string | null;
    };
    expect(run.verdict).toBe("accepted");
    expect(run.verdict).not.toBe("failed");
    expect(run.status).toBe("awaiting-approval");
    expect(run.message_id).toBe("asked-1");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toEqual({ n: 0 });
    const step = sqlite.prepare("SELECT kind, verdict, detail FROM autopilot_steps").get() as {
      kind: string;
      verdict: string;
      detail: string;
    };
    expect(step.kind).toBe("sent");
    expect(step.verdict).toBe("awaiting approval");
    expect(step.detail).toMatch(/ready for you to publish/i);
  });

  it("still reports a failure when the turn saved neither a snapshot nor a held change", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mocks.database = database;
    mocks.checkIdea.mockResolvedValue(acceptedCheck);
    mocks.webmasterTurn.mockImplementation(async () => {
      const now = new Date().toISOString();
      sqlite
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('asked-1', 'site-own', 'user', ?, NULL, 'owner', ?, NULL)")
        .run(acceptedCheck.instruction, now);
      sqlite
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('answer-1', 'site-own', 'assistant', 'I could not change the page.', NULL, 'owner', ?, NULL)")
        .run(now);
    });

    const redirected = await runAction();

    expect(redirected).toBe("/c/tenant-a/opportunities/op?notice=turn-failed");
    expect(mocks.settleChange).not.toHaveBeenCalled();
    const run = sqlite.prepare("SELECT verdict, reason FROM idea_runs").get() as { verdict: string; reason: string };
    expect(run.verdict).toBe("failed");
    expect(run.reason).toMatch(/^nothing went live:/);
  });

  it("keeps the snapshot publish path unchanged", async () => {
    const { database, sqlite } = siteWorld([
      { id: "site-own", url: "https://ideas.example.test", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mocks.database = database;
    mocks.checkIdea.mockResolvedValue(acceptedCheck);
    mocks.webmasterTurn.mockImplementation(async () => {
      const now = new Date().toISOString();
      sqlite
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('asked-1', 'site-own', 'user', ?, NULL, 'owner', ?, NULL)")
        .run(acceptedCheck.instruction, now);
      sqlite
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES ('answer-1', 'site-own', 'assistant', 'I changed the page.', NULL, 'owner', ?, 'snapshot-1')")
        .run(now);
    });

    const redirected = await runAction();

    expect(redirected).toBe("/c/tenant-a/opportunities/op?notice=verified");
    expect(mocks.settleChange).toHaveBeenCalledOnce();
    const run = sqlite.prepare("SELECT verdict FROM idea_runs").get() as { verdict: string };
    expect(run.verdict).toBe("accepted");
  });
});
