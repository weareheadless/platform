import type { WorkBrief } from "@platform/contracts";

/**
 * The platform a customer edits their site on. It is a binding, not a guess from the domain:
 * a prompt that says "edit in Wix" for a Payload site wastes the reader's time.
 */
export type Platform = "wix" | "payload_helloada" | "wordpress" | "webflow" | "repo" | "unknown";

const PLATFORM_NOTES: Record<Platform, string> = {
  wix: "This site runs on Wix. Edit the page in the Wix editor, or through the site's connected repository when it has one. The page's SEO title and description are set per page in Wix's SEO settings. A Wix edit is a draft until the site is published.",
  payload_helloada: "This site runs on HelloAda (Payload CMS). Edit the page in the Payload admin; changes publish from there. Do not edit the generated site code.",
  wordpress: "This site runs on WordPress. Edit the page in the block editor, and set the SEO title and description in the SEO plugin's panel for that page.",
  webflow: "This site runs on Webflow. Edit the page in the Webflow Designer, set the SEO title and description in the page settings, and publish the site after the change.",
  repo: "This site is built from a code repository. Make the change on a branch, keep the URL unchanged, open a pull request, and deploy through the site's normal pipeline.",
  unknown: "The platform is not recorded. Make the change wherever this page is edited, keep the URL unchanged, and publish.",
};

/** The same for every customer: what not to break while doing the job. */
const DO_NOT = [
  "Change only the page named above. Leave every other page as it is.",
  "Keep the page's URL. Moving it breaks the measurement this task is judged on.",
  "Invent no facts, prices, claims, dates or reviews. Use only what the page and the site already say.",
  "Add no dependency, script or tracking tag.",
];

const NOT_RECORDED = "not recorded";

export type PromptContext = {
  domain: string;
  platform: Platform;
};

export function platformNotes(platform: Platform): string {
  return PLATFORM_NOTES[platform];
}

/**
 * Render the work brief as an agent prompt.
 *
 * Pure: no network, no model, no clock. The same brief and context always produce the same
 * text, so each platform's output is a snapshot test. A field the brief does not carry is
 * printed as "not recorded"; the renderer never fills a gap with a guess.
 */
export function renderAgentPrompt(brief: WorkBrief, ctx: PromptContext): string {
  const lines: string[] = [];
  lines.push(`# Fix this page on ${ctx.domain}`);
  lines.push("");
  lines.push("## Goal");
  lines.push(brief.title.trim() || NOT_RECORDED);
  lines.push("");
  if (brief.action?.trim()) lines.push(brief.action.trim());
  else lines.push(NOT_RECORDED);
  lines.push("");

  if (brief.outcome?.trim() || brief.initiativeId) {
    lines.push("## Outcome");
    lines.push(brief.outcome?.trim() || NOT_RECORDED);
    lines.push("");
  }

  lines.push("## Page");
  if (brief.newPage === true) {
    const hint = typeof (brief as { pageUrl?: string | null }).pageUrl === "string" ? " (target: the URL the brief names)" : "";
    lines.push(`Create a new page${hint}.`);
  } else if (brief.pageUrl?.trim()) {
    lines.push(brief.pageUrl.trim());
  } else {
    lines.push(`Page ${NOT_RECORDED}.`);
  }
  if (Array.isArray(brief.pages) && brief.pages.length > 0) {
    lines.push("");
    lines.push("Pages in this initiative:");
    for (const page of brief.pages) lines.push(`- ${page.trim()}`);
  }
  lines.push("");

  lines.push("## Evidence");
  const window = brief.pageQueryWindowDays;
  if (brief.pageQueries.length === 0) {
    lines.push("No measured queries were recorded for this page.");
  } else {
    lines.push(
      window ? `What this page was seen for, from Search Console over ${window} days:` : "What this page was seen for, from Search Console:",
    );
    for (const query of brief.pageQueries) {
      const position = typeof query.position === "number" ? `position ${query.position}` : "position not recorded";
      lines.push(`- "${query.query}": ${query.impressions} impressions, ${position}`);
    }
    const count = brief.pageQueryCount;
    if (count > brief.pageQueries.length) {
      lines.push(`(${count - brief.pageQueries.length} more queries were not listed here.)`);
    }
  }
  lines.push("");

  lines.push("## What to change");
  lines.push(brief.action?.trim() || NOT_RECORDED);
  lines.push("");

  if (brief.doneWhen !== undefined && brief.doneWhen !== null) {
    lines.push("## Done when");
    lines.push(brief.doneWhen.trim() || NOT_RECORDED);
    lines.push("");
  }

  if (brief.reviewDate !== undefined && brief.reviewDate !== null) {
    lines.push("## Review date");
    lines.push(brief.reviewDate.trim() || NOT_RECORDED);
    lines.push("");
  }

  if (Array.isArray(brief.editorialRules)) {
    lines.push("## Editorial rules");
    if (brief.editorialRules.length === 0) lines.push(NOT_RECORDED);
    else for (const rule of brief.editorialRules) lines.push(`- ${rule}`);
    lines.push("");
  }

  lines.push("## Do not");
  const manyPages = Boolean(brief.initiativeId) || (Array.isArray(brief.pages) && brief.pages.length > 1);
  const doNot = manyPages
    ? [
        "Change only the pages named above. Leave every other page as it is.",
        "Keep each page's URL. Moving one breaks the measurement this task is judged on.",
        ...DO_NOT.slice(2),
      ]
    : DO_NOT;
  for (const rule of doNot) lines.push(`- ${rule}`);
  lines.push("");

  lines.push("## How you'll know it worked");
  lines.push(brief.successMeasure?.trim() || NOT_RECORDED);
  lines.push("");

  if (Array.isArray(brief.attachedCards) && brief.attachedCards.length > 0) {
    lines.push("## Attached cards");
    for (const card of brief.attachedCards) {
      const title = typeof card.title === "string" ? card.title.trim() : "";
      lines.push(`- ${card.id}${title ? `: ${title}` : ""}`);
    }
    lines.push("");
  }

  lines.push("## Platform notes");
  lines.push(PLATFORM_NOTES[ctx.platform]);
  lines.push("");

  lines.push("## When you're done");
  lines.push(
    manyPages
      ? "Report back with: each page's URL, what you changed, and when it went live. Send this summary to your weareheadless contact."
      : "Report back with: the page URL, what you changed, and when it went live. Send this summary to your weareheadless contact.",
  );
  lines.push("");

  return lines.join("\n");
}
