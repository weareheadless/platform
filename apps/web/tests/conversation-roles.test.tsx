import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { MarketingConversationEntry } from "@/components/marketing-conversation-entry";
import { assistantScope, CONVERSATION_ROLES } from "@/lib/conversation-roles";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

describe("conversation roles", () => {
  it("says who acts on each surface and what it never does", () => {
    expect(CONVERSATION_ROLES.assistant.does).toMatch(/Nothing goes live until you publish or approve it/);
    expect(CONVERSATION_ROLES.marketing.does).toMatch(/Nothing here changes your website/);
    expect(CONVERSATION_ROLES.leads.does).toMatch(/Nothing here replies to them/);
  });

  it("names the website the assistant is about, or only the approval rule", () => {
    expect(assistantScope("Sample studio")).toBe("About Sample studio · changes wait for you");
    expect(assistantScope(null)).toBe("Changes wait for you");
  });

  it("states the marketing team's role on Today's entry, not on the overview's question list", () => {
    const today = renderToStaticMarkup(<MarketingConversationEntry customerId="acct" siteId="s1" questions={[]} />);
    expect(today).toContain(CONVERSATION_ROLES.marketing.does);
    expect(today).toContain('href="/c/acct/marketing/conversation?siteId=s1"');
    const overview = renderToStaticMarkup(<MarketingConversationEntry customerId="acct" siteId="s1" questions={[]} overview />);
    expect(overview).not.toContain(CONVERSATION_ROLES.marketing.does);
  });

  it("uses the one definition on every chat entry point", () => {
    expect(source("components/assistant-dock.tsx")).toMatch(/assistantScope\(conversation\?\.siteName\)/);
    expect(source("components/webmaster-chat.tsx")).toMatch(/assistantScope\(null\)/);
    expect(source("app/c/[customerId]/marketing/conversation/page.tsx")).toContain("CONVERSATION_ROLES.marketing.does");
    expect(source("app/c/[customerId]/site/[siteId]/leads/page.tsx")).toContain("CONVERSATION_ROLES.leads.does");
  });

  it("points from the assistant to the team and to Leads for the assistant's own site, without new actions", () => {
    const dock = source("components/assistant-dock.tsx");
    expect(dock).toContain("/marketing/conversation?siteId=${encodeURIComponent(conversation.siteId)}");
    expect(dock).toContain("/site/${encodeURIComponent(conversation.siteId)}/leads");
    // The dock's only server calls are still reading and asking the site's own conversation.
    expect(dock.match(/Action\(/g)?.length).toBe(dock.match(/(?:readAssistantAction|askAssistantAction)\(/g)?.length);
  });
});
