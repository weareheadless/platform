/**
 * The first build: the turn that writes a new site from its brief. Split out of webmaster.ts;
 * behaviour is unchanged.
 */
import { type CarriedMessage } from "./agent";
import type { D1Database } from "./d1";
import { all, first } from "./db";
import { flushPhotoDownloads, PHOTO_TOOL_NAMES } from "./photos";
import { readSiteById, setIndexable, type SiteRow } from "./sites";
import { askSiteAgent, readSiteAgent, saveSiteAgent, type SiteAgent } from "./site-agent-api";
import { ensurePlatformWorkspace } from "./site-repo";
import { FIRST_BUILD_BUDGET_MS, FIRST_BUILD_HOLD_NOTE, FIRST_BUILD_STOPPED, SYSTEM, withTimeout } from "./webmaster-prompts";
import { answerWithIdIfUnanswered, openConversation, saveMessage } from "./webmaster-messages";
import { BLOCKS_FIELD, mergeBlocks, type PageBlocks, partitionSections } from "./webmaster-blocks";
import { afterResponse, designSystem, fillEmptyImages, finishTurn, modelCall, recipeOf, recordUsage, resolvePhotoKeywords, resolvePhotosBestEffort, runLoop, runSectionWriter, startTurn } from "./webmaster-loop";
import { recordWorkingCopy } from "./webmaster-turn";

// --- The first build ----------------------------------------------------------------------
//
// One answer that rewrites every page is long and written token by token: about 14,000
// tokens took 99 s. So the first build splits the work: code reads the whole site first (no
// model round spent reading); one short call gives every page a brief; then one writer per
// page and one call for the look, menus and tagline all run at the same time.

const FIRST_BUILD_CONTEXT = `

This is the first build of a brand-new site. It still shows the template's sample company (an energy-software company called "Halden"). The owner has just described their business. Everything about the site is in the owner's message below (pages with their sections, theme, code, menus, settings), so you don't need to read anything. One of you plans the pages; then one writer per page rewrites it while another sets the look, and another fills the content collections (products and services, questions), all at the same time.`;

const LOOK = `${FIRST_BUILD_CONTEXT}

Your part is the look. Do it in one step:
- content_update on the theme ("theme", id "site"): colours, font pairing, corners and motion that fit the business and the feel they asked for (lively for bold or playful, calm otherwise). Keep text readable. You may also set site-wide CSS in the code entry ("code", id "site") if the feel calls for it.
Then answer with one short sentence.`;

const PLANNER = `${FIRST_BUILD_CONTEXT}

Your part is planning the pages. Be quick and brief: the writers are waiting for you. Call assign_pages once: the voice for the whole site in one or two sentences (language, tone, how to address visitors) and a brief for every page in one or two sentences: the page's title, what it is for, and which sections to remove. The writers see the page and the owner's message themselves, so don't repeat them. Use only facts from the owner's message. Sections that need facts you were not given (prices, testimonials, client logos, statistics, team members, awards) are removed, never invented. A page that only makes sense with prices ("Pricing") becomes a page about what they offer, without prices. Ask the writers to replace every template photo (they show buildings and offices) with a fitting one. What the business sells or offers, and the questions the owner answered, are being put in the "products" and "faqs" collections by another helper: brief the writers to show them with "From your content" sections (marketing_collection, source products or faqs) instead of writing them inline, and to drop the template's testimonials, logos and pricing sections.

Then answer with one short sentence.`;

const SUMMARY = `

The first build of the owner's site has just finished: the look, the menus and every page were done by separate helpers, whose reports are below. Write the message the owner reads now, in their language, short (at most about 150 words): what their site now has (one line per page, as it really is: use the reports, not the plan), a short list of the facts you need from them to finish (for example address, opening hours, prices, their own photos), that They see your products, services and questions in Content where they can edit them or add more (and add real customer testimonials or blog posts there), and that they can ask you for any change to the design. If a report says something failed or photos were unavailable, say so plainly and what they can ask you to do. The whole first build is prepared as one change the owner looks at and approves beside this chat; say it is ready for her to look at and approve (never that it is live), end by inviting them to review it and to ask for any change.`;

const WRITER = `

This is the first build of a brand-new site, which still shows the template's sample company ("Halden", energy software). The site has been planned; you rewrite one page, and only that page, from its brief. Other writers are rewriting the other pages at the same time, in the same voice.

How to work, in as few steps as possible:
1. If you need photos, run all your photo searches together in your first step (parallel tool calls); one search per image field of the sections you keep.
2. Call content_update by your second step, once for your page, with its complete new "content" list and its title. For each image field put {"photo_id": "…", "alt": "…"} with the photo you chose by looking at the results and alt text in the site's language; it is turned into the photo's value for you. Keep each section's "_type", "_version" and "_key"; set every text field in the site's language; follow the section types' fields below (a choice field accepts only its listed options).
3. Then answer with one short sentence saying what you did, or what you couldn't do.
What the business offers and its questions are in the "products" and "faqs" collections (another helper is filling them now): show them with a marketing_collection section (source "products" or "faqs", your own headline) rather than writing them inline.
If photos are unavailable, keep the images that are there and write the page anyway: the text matters most.
If an update fails, read the error, fix it and send it again.`;

/**
 * The home page's writer prompt when its sections are split across parallel writers. It is the
 * WRITER prompt with one page's work divided: each writer owns a contiguous group of the page's
 * sections and returns only those, so the merge can join them back without loss.
 */
const GROUP_WRITER = `

This is the first build of a brand-new site, which still shows the template's sample company ("Halden", energy software). The site has been planned; you rewrite part of one page, and only that part, from its brief. Several writers share the page: each owns a group of its sections, and code joins their groups back into the one page when they have all finished. Other writers are rewriting the other groups and the other pages at the same time, in the same voice.

How to work, in as few steps as possible:
1. If you need photos, run all your photo searches together in your first step (parallel tool calls); one search per image field of the sections in your group.
2. Call write_sections by your second step, once, with your group's sections: every section of your group, in the page's order, each with its "_type", "_version" and "_key" and every text field written for this business in the site's language. For each image field put {"photo_id": "…", "alt": "…"} with the photo you chose by looking at the results, or the value this page's rules tell you to use; it is turned into the photo's value for you. Follow the section types' fields below (a choice field accepts only its listed options).
3. Then answer with one short sentence saying what you did, or what you couldn't do.
Never drop a section of your group and never reorder the ones you keep: every section of your group must be in your reply. If the brief tells you to remove a section, still return it, as {"_key": "…", "remove": true}: code removes it. Write only your own group's sections and never another writer's.
What the business offers and its questions are in the "products" and "faqs" collections (another helper is filling them now): show them with a marketing_collection section (source "products" or "faqs", your own headline) rather than writing them inline.
If photos are unavailable, keep the images that are there and write the page anyway: the text matters most.
If write_sections is refused, read the reason, fix it and call it again.`;

/** The one tool a group writer answers through: its own group's blocks, checked by code. */
const WRITE_SECTIONS_TOOL = {
  type: "function",
  function: {
    name: "write_sections",
    description:
      "Return the rewritten sections of your group, in the page's order. Every section of your group must be present, each with its _key, _type and _version; never include a section from another group. To remove a section the brief says to remove, put {\"_key\": \"…\", \"remove\": true} in its place.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The page's title, only if it should change" },
        blocks: { type: "array", items: { type: "object" }, description: "Your group's sections, in the page's order" },
      },
      required: ["blocks"],
    },
  },
};

const ASSIGN_PAGES_TOOL = {
  type: "function",
  function: {
    name: "assign_pages",
    description: "Give the writers the site's voice and one brief per page. Every page of the site needs a brief.",
    parameters: {
      type: "object",
      properties: {
        voice: { type: "string", description: "Language, tone, how visitors are addressed, words to use" },
        pages: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string", description: "The page's id" }, brief: { type: "string" } },
            required: ["id", "brief"],
          },
        },
      },
      required: ["voice", "pages"],
    },
  },
};

const CATALOGUE = `
This is the first build of a brand-new site. Your part is its content collections; others are writing the pages and the look at the same time.
In as few steps as possible:
1. In one step, search one photo for each product or service you will create (parallel searches).
2. In the next step, call content_create for all of them at once:
- "products": every product or service the owner's description names. title; summary (one or two sentences, from their words, in their language); price only if they gave one, written as they did; image {"photo_id": "…", "alt": "…"} chosen by looking at the results.
- "faqs": only questions whose answer is in the description (for example where they work, what is included, how to book). title = the question as a customer would ask it; answer from their words. None if the description answers none.
Never create testimonials or posts, and never invent a fact. Then answer with one short sentence saying what you created.`;

const CATALOGUE_TOOLS = new Set(["content_create"]);
const LOOK_TOOLS = new Set(["content_update"]);
const WRITER_TOOLS = new Set(["content_update", "schema_get_block_type"]);

/** The fields of each section type's current version, without the version history. */
function sectionTypes(listText: string): string {
  try {
    const list = JSON.parse(listText) as { items?: { slug: string; label?: string; currentVersion?: number; versions?: { version: number; fields: unknown }[] }[] };
    return JSON.stringify(
      (list.items ?? []).map((type) => ({
        type: type.slug,
        version: type.currentVersion,
        label: type.label,
        fields: type.versions?.find((version) => version.version === type.currentVersion)?.fields ?? null,
      })),
    );
  } catch {
    return listText;
  }
}

/**
 * `modelBrief` is what the writers read; `brief` is what the conversation shows. They differ by
 * the things the owner does not need to read back — the exact media values of the photos they
 * sent, for instance — and nothing else.
 */
export async function firstBuildTurn(database: D1Database, site: SiteRow, brief: string, author: string, modelBrief: string = brief, carried: CarriedMessage[] = []): Promise<void> {
  const started = Date.now();
  const deadline = started + FIRST_BUILD_BUDGET_MS;
  let asked: string | null = null;
  let built = false;
  try {
    asked = await openConversation(database, site.id, carried, brief, author);
    // A build that cannot even read its site is still a turn: it answers, below.
    if (isPlatformCodeSite(site)) {
      // SITE-STANDARD rules 1 and 2: a platform site's pages, theme and menus are its own code.
      // The first build is one workspace turn writing src/site/ in the site's repository; what it
      // leaves in the working copy is recorded as one held code change for the owner's press.
      built = await buildFirstVersionCode(database, site, modelBrief, author, started, deadline);
    } else {
      await withTimeout(buildFirstVersion(database, site, modelBrief, author, started, deadline, asked), deadline - Date.now(), "the first build");
      built = true;
    }
  } catch (error) {
    console.error(`[webmaster] ${site.id} first build stopped`, error);
  }
  // finishTurn stores the build's own message; this is the word for a build that stopped before
  // it could. It is aimed at the brief, so it can never answer a later chat message (or an older
  // pending one, if the brief itself could not even be stored).
  if (asked) {
    await answerWithIdIfUnanswered(database, site.id, FIRST_BUILD_STOPPED, asked).catch((error) =>
      console.error(`[webmaster] ${site.id} could not store an answer`, error),
    );
  }
  // A site whose first build finished is indexable (platform rule). A build that stopped stays
  // in staging (noindex) until a later turn finishes the pages.
  if (built) await setIndexable(site.id).catch((error) => console.error(`[webmaster] ${site.id} could not clear staging`, error));
  // The build's writers (the home page's parallel groups among them) queued a download
  // notification per photo they chose; send them after the response, whatever path the build took.
  await afterResponse(flushPhotoDownloads(database));
}

/** Whether this site's first build writes code in its own repository (SITE-STANDARD). */
function isPlatformCodeSite(site: SiteRow): boolean {
  const hosting = site.hosting ?? (site.provider === "wix" ? "wix" : site.provider === "worker" ? "worker" : "platform");
  return hosting === "platform";
}

/**
 * The workspace a platform site's first build runs in, creating its repository and workspace row
 * when they do not exist yet. New sites queue those steps after provisioning, but the first build
 * can be triggered right away, so it ensures them itself rather than racing.
 */
async function ensureCodeWorkspace(database: D1Database, site: SiteRow): Promise<SiteAgent> {
  let agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent || !site.code_repo?.trim()) {
    await ensurePlatformWorkspace(database, {
      id: site.id,
      customer_id: site.customer_id,
      name: site.name,
      provider: site.provider,
      hosting: site.hosting,
      code_repo: site.code_repo,
    });
    agent = await readSiteAgent(database, site.id).catch(() => null);
  }
  if (!agent) throw new Error("the site's workspace is not configured, so its code cannot be changed");
  return agent;
}

/**
 * Ask the workspace for one turn. A freshly created workspace bearer may not be in the coordinator's
 * cached tenant list for a moment, so a 401 on the enqueue is retried until the turn's budget runs
 * out: nothing was accepted, so retrying cannot start a duplicate turn.
 */
async function askWorkspaceTurn(
  agent: SiteAgent,
  prompt: string,
  options: { turnMs: number; deadline: number; context?: string },
): Promise<Awaited<ReturnType<typeof askSiteAgent>>> {
  for (;;) {
    try {
      return await askSiteAgent(agent, prompt, undefined, { turnMs: options.turnMs, context: options.context });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const waitingForTenant = message.includes("would not take the message (401)");
      if (!waitingForTenant || Date.now() + 10_000 >= options.deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

const FIRST_BUILD_CODE = `This is the first build of the owner's new site. Write its pages, theme and menus as code in this repository — not in any CMS. The CMS is a database of collections only; never write pages, theme or code to the CMS.

Work efficiently: this turn has a limited tool budget. Read only what you need — AGENTS.md, src/site/config.ts, src/site/pages/home.ts and, when a design is named, that design's recipe.md and its starter under src/designs/<id>/site/. Do not search the web, fetch URLs, run curl, upload media, inspect /workspace, start a dev server or look at the API. Write the files first, then run \`npm run build\` and fix any error it reports.

How this repository works:
- The template's sample company ("Halden") lives in src/site/pages/home.ts, pricing.ts, contact.ts and src/site/config.ts; replace its copy.
- src/site/pages/*.ts holds each page as a TypeScript module exporting a page object: title, description and content (an array of blocks with _type, _version: 1 and a unique _key). src/site/pages/index.ts maps each URL slug to its module and exports SITE_PAGES; add a module and its slug there for every page you create, and remove a page by taking it out of src/site/pages/index.ts.
- src/site/config.ts holds the look and navigation: theme tokens, menus (primary, footer_product, footer_company, footer_support), the wordmark and site-wide code. Edit these values directly.
- Each block's fields must match the fields in the page module you started from (the design's starter under src/designs/<id>/site/pages/, or the template's own src/site/pages/) and emdash-env.d.ts; never invent a block type or field.
- Images: do not search for or invent photographs and never write an external photo URL. Leave image fields out (the design's blocks render without them) unless the owner supplied a media-library image id.

What to write:
- Rewrite the pages for this business from the owner's description. Keep the pages a visitor needs (home at minimum; pricing or contact only when they make sense for this business — remove a page by taking it out of src/site/pages/index.ts and deleting its module or leaving it unused).
- Set the theme and menus in src/site/config.ts for this business: palette tokens, font pairing, corners, motion, wordmark, and menu labels/links in the owner's language. Point links only at pages or anchors that exist. Only add a contact link (tel:, mailto:, sms:, https://wa.me/) when the owner gave that fact; never write an item with an empty URL.
- Never invent facts (prices, addresses, phone numbers, emails, opening hours, testimonials, client logos, statistics or guarantees). If a section needs a fact the owner did not give, remove that section or write a truthful version that needs no fact.
- Leave your changes uncommitted in this working copy: the platform holds them as one change for the owner to review and approve. Do not commit or push.
- Run \`npm run build\` and fix any error until the build passes.

When you are done, answer with a short message in the owner's language (at most 120 words) saying what pages the site now has, and that the change is ready for the owner to review and approve beside the chat — never that it is live or done.`;

const FIRST_BUILD_DESIGN = `The owner chose the site design. Its starter — the design's own page copy, theme and menus, as code — is in this repository under src/designs/DESIGN_ID/site/.
- Start from that starter in one shell step, which copies it over the site's own files and fixes the one import the copy moves:
  cp src/designs/DESIGN_ID/site/config.ts src/site/config.ts
  rm -f src/site/pages/*.ts
  cp src/designs/DESIGN_ID/site/pages/*.ts src/site/pages/
  sed -i 's#"../../../../../emdash-env"#"../../../emdash-env"#' src/site/pages/*.ts
  Then read what you copied. Do not edit anything under src/designs.
- theme.design is already "DESIGN_ID" in src/site/config.ts: keep it. Use that design's fonts, colours and motion rules from its recipe.
- The starter is a sample business and is not the owner's. Rewrite every title, description and text field in src/site/pages/*.ts, and every palette token, wordmark and menu label/link in src/site/config.ts, for this business — following src/designs/DESIGN_ID/recipe.md slot by slot (and src/designs/DESIGN_ID/directions/DIRECTION_ID.md when a direction is named below). Keep the design's section types, their order, their _version and their _key values; never invent a block type or field.
- Drop every image field: the starter's images name media this site does not have, and the design's blocks render without them.
- Never keep a sample name, sample address, sample price, sample review or sample work in the finished page, and never leave a link, app address or API endpoint that is not the owner's.`;
const FIRST_BUILD_NO_DESIGN = `No design was chosen for this site. Leave theme.design unset in src/site/config.ts and use the template's generic marketing_ section types in src/site/pages/*.ts as the model: rewrite each kept section's fields for this business, drop sections that would need facts the owner did not give, and set a fitting palette/font pairing/motion in the theme.`;

/** Exported for the every-design test (apps/web/tests/design-starters.test.ts). */
export function firstBuildCodeInstructions(site: SiteRow, design: Awaited<ReturnType<typeof recipeOf>>): string {
  const designBlock = design
    ? FIRST_BUILD_DESIGN.replaceAll("DESIGN_ID", design.id).replaceAll("DIRECTION_ID", site.direction ?? "")
    : FIRST_BUILD_NO_DESIGN;
  const directionLine = design?.direction
    ? `\n\nCreative direction chosen for this business (read src/designs/${design.id}/directions/${site.direction}.md; it says what the design must make a visitor feel and which details carry it):\n${design.direction}`
    : "";
  return `--- First build instructions (follow these for this turn) ---\n\n${FIRST_BUILD_CODE}\n\n${designBlock}${directionLine}`;
}

/**
 * The owner's brief is the message and the build instructions travel as context: the workspace
 * caps one message (and a long brief plus the instruction block would push the brief off the end),
 * while its context channel carries the instructions whole.
 */
function firstBuildCodeMessage(site: SiteRow, brief: string): string {
  return `This is the first build of the owner's new site. Write its pages, theme and menus as code in this repository following the first-build instructions in the context above (src/site/pages, src/site/config.ts), leave the changes uncommitted, run npm run build until it passes, then answer for the owner.\n\nThe business name: ${site.name ?? "the owner's business"}\n\n${brief}`;
}

/**
 * SITE-STANDARD first build: one workspace turn writes the site's code, and what it leaves in the
 * working copy becomes one held code proposal/review. Nothing is written to CMS pages, theme or
 * code, and nothing is live until the owner stages and presses publish.
 */
async function buildFirstVersionCode(database: D1Database, site: SiteRow, brief: string, author: string, started: number, deadline: number): Promise<boolean> {
  const ensured = await ensureCodeWorkspace(database, site);
  // Recording the working copy records the review, and recording reads the site's repository from
  // the row: the row written or updated by ensuring the workspace is read back here.
  const current = (await readSiteById(database, site.id).catch(() => null)) ?? { ...site, code_repo: site.code_repo ?? null };
  const design = await recipeOf(current);
  const instructions = firstBuildCodeInstructions(current, design);
  const message = firstBuildCodeMessage(current, brief);
  console.log(`[webmaster] ${site.id} first build (code): workspace turn in ${current.code_repo ?? "the site repository"} at ${Date.now() - started} ms`);
  const answer = await askWorkspaceTurn(ensured, message, {
    turnMs: Math.max(60_000, deadline - Date.now()),
    deadline,
    context: instructions,
  });
  if (answer.conversationId !== ensured.conversationId) {
    await saveSiteAgent(database, { ...ensured, conversationId: answer.conversationId }).catch((error) => {
      console.error(`[webmaster] ${site.id} could not keep its workspace conversation`, error);
    });
  }
  if (answer.unsettled) throw new Error("the workspace did not finish the first build in time");
  if (answer.error) throw new Error(answer.error);
  const reply = answer.reply.trim();
  if (!reply) throw new Error("the workspace finished without an answer");
  await saveMessage(database, site.id, "assistant", reply, [], author, null, answer.timings);
  if (!answer.working?.dirty) {
    console.error(`[webmaster] ${site.id} first build (code) left no changes in the working copy`);
    return false;
  }
  console.log(`[webmaster] ${site.id} first build (code): workspace changes ${answer.working.files.join(", ")} in ${Date.now() - started} ms`);
  await recordWorkingCopy(database, current, "Build your new site from your description", reply, answer.working, author);
  return true;
}

async function buildFirstVersion(database: D1Database, site: SiteRow, brief: string, author: string, started: number, deadline: number, asked: string): Promise<void> {
  const [{ turn, jwk, callTool, toolsFor }, design] = await Promise.all([startTurn(database, site, deadline), recipeOf(site)]);
  // On a design site the pages are the design's finished starter, not the template's sample company.
  const adapt = (text: string) =>
    design
      ? text
          .replace(/It still shows the template's sample company[^.]*\./, `It shows the "${design.name}" design's finished starter pages, filled with a sample business.`)
          .replace(/, which still shows the template's sample company \("Halden", energy software\)/, ` with the "${design.name}" design, which shows a sample business`)
          .replace(/replace every template photo \(they show buildings and offices\)/, "replace every sample photo")
          // The design's own sections already show the collections; nothing to add.
          .replace(/What the business offers and its questions are in the[^\n]*\n/, "")
      : text;
  const DESIGN_LOOK = design
    ? `\n\nThis site has a finished design. On the theme, set only the colour fields of the palette from the recipe that fits this business, or the one the creative direction names (all empty for the default palette); leave fonts, corners and motion as they are. Keep the menus' structure and links; only rewrite their labels in the owner's language to match the pages. The one exception is a contact link (tel:, mailto:, sms:, https://wa.me/): keep it only for a phone number, email address or number the owner gave you, and otherwise remove that item (never an item with an empty URL).`
    : "";
  // With a direction's own photo set, every image field is filled from it: the model writes
  // {"photo": keywords} and never searches, so a page cannot be left with the sample pictures.
  const PHOTO_RULE = design?.photos
    ? `\n\nPHOTOS: every image field of this page (a photo, image, or a product's photo) must be {"photo": "<three or four English words describing the picture>", "alt": "<what it shows, in the site's language>"}. They are filled in for you from this design's photo set after you answer; do not use any photo tool. A page that keeps a sample photo is a failed page.`
    : "";
  const DESIGN_WRITER = design
    ? `${PHOTO_RULE}\n\nThis page belongs to a finished design. Keep every section, in the same order, with its "_type", "_version" and "_key". Fill each text field following the recipe's instructions for that slot (respect its lengths), set links as it says, and replace every photo — where this business has a creative direction, its photo rules and its voice win over the recipe's examples. Sections that show a collection (products, questions, posts) fill themselves: write only their headings. Leave a contact field empty when the owner gave no such fact: it then disappears.`
    : "";

  // Read the whole site at once: facts, so no model round is spent on them.
  const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callTool(name, args)) as any;
  const [list, theme, code, menuList, settings, blockTypes] = await Promise.all([
    json("content_list", { collection: "pages", limit: 100 }),
    callTool("content_get", { collection: "theme", id: "site" }),
    callTool("content_get", { collection: "code", id: "site" }),
    json("menu_list"),
    callTool("settings_get", {}),
    callTool("schema_list_block_types", {}),
  ]);
  const pageIds = ((list.items ?? []) as { id: string }[]).map((item) => item.id);
  const [pages, menus] = await Promise.all([
    Promise.all(pageIds.map((id) => json("content_get", { collection: "pages", id }))),
    Promise.all(((menuList ?? []) as { name: string }[]).map((menu) => json("menu_get", { name: menu.name }))),
  ]);
  const pageById = new Map(pages.map((page) => [page.item.id as string, page]));
  console.log(`[webmaster] ${site.id} first build: read ${pages.length} pages and ${menus.length} menus in ${Date.now() - started} ms`);

  const siteNow = `${brief}\n\n--- The site as it is now ---\nPages:\n${pages
    .map((page) => JSON.stringify({ id: page.item.id, slug: page.item.slug, title: page.item.data?.title, sections: page.item.data?.content }))
    .join("\n")}\n\nTheme: ${theme}\n\nCode: ${code}\n\nMenus: ${JSON.stringify(menus)}\n\nSettings: ${settings}`;
  const noPhotos = (tools: unknown[]) => tools.filter((tool) => !PHOTO_TOOL_NAMES.has((tool as { function: { name: string } }).function.name));

  // The writers and the look (theme, menus, tagline) start as soon as the plan has a brief
  // for every page.
  type Plan = { voice: string; pages: { id: string; brief: string }[] };
  let resolvePlan: (plan: Plan | null) => void = () => undefined;
  const planned = new Promise<Plan | null>((resolve) => (resolvePlan = resolve));

  // The look waits for the plan so menu labels match the new page titles; the writers take
  // longer, so this costs no time.
  const look = planned.then((plan) => !plan ? "" : runLoop(turn, {
    label: "look",
    messages: [
      { role: "system", content: SYSTEM + designSystem(design) + adapt(LOOK) + DESIGN_LOOK + FIRST_BUILD_HOLD_NOTE },
      { role: "user", content: `${siteNow}\n\n--- The page plan (the writers are rewriting the pages now; label the menus to match) ---\n${plan.pages.map((page) => `- /${pageById.get(page.id)?.item.slug === "home" ? "" : pageById.get(page.id)?.item.slug}: ${page.brief}`).join("\n")}` },
    ],
    tools: noPhotos(toolsFor(LOOK_TOOLS)),
    allowed: LOOK_TOOLS,
    maxRounds: 3,
    guard: (name, args) =>
      name === "content_update" && !["theme", "code"].includes(String(args.collection)) ? "Your part is the theme and the code entry; the writers rewrite the pages." : null,
  })).catch((error) => {
    console.error(`[webmaster] ${site.id} look`, error);
    return "";
  });

  // A design's recipe already plans every page: no planning call.
  if (design) {
    resolvePlan({
      voice: "As the design's recipe says, in the owner's language.",
      pages: pageIds.map((id) => ({ id, brief: `Fill the ${pageById.get(id)?.item.slug ?? id} page slot by slot, as the recipe says.` })),
    });
  }
  const planning = design ? Promise.resolve("") : runLoop(turn, {
    label: "plan",
    messages: [
      { role: "system", content: SYSTEM + PLANNER + FIRST_BUILD_HOLD_NOTE },
      { role: "user", content: siteNow },
    ],
    tools: [ASSIGN_PAGES_TOOL],
    allowed: new Set(),
    maxRounds: 3,
    local: {
      assign_pages: (args) => {
        const proposed = args as { voice?: string; pages?: { id: string; brief: string }[] };
        // A page may be named by its id or its slug; both identify it.
        const idOf = (ref: string) => (pageById.has(ref) ? ref : pages.find((page) => page.item.slug === ref)?.item.id ?? ref);
        proposed.pages = (proposed.pages ?? []).map((page) => ({ ...page, id: idOf(String(page.id ?? "")) }));
        const briefed = new Set(proposed.pages.filter((page) => page.brief?.trim()).map((page) => page.id));
        const missing = pageIds.filter((id) => !briefed.has(id));
        if (!proposed.voice?.trim() || missing.length) {
          return `Error: every page needs a brief and the site needs a voice. Missing briefs for: ${missing.map((id) => pageById.get(id)?.item.slug ?? id).join(", ") || "none"}${proposed.voice?.trim() ? "" : "; voice is empty"}.`;
        }
        console.log(`[webmaster] ${site.id} first build: planned in ${Date.now() - started} ms`);
        resolvePlan({ voice: proposed.voice, pages: (proposed.pages ?? []).filter((page) => pageById.has(page.id)) });
        return "Briefs sent to the writers; they are writing the pages now.";
      },
    },
  })
    .catch((error) => {
      console.error(`[webmaster] ${site.id} plan`, error);
      return "";
    })
    .finally(() => resolvePlan(null));

  // The content collections: products and questions from the owner's own words, saved as drafts
  // for the same one change the rest of the build makes.
  const catalogue = runLoop(turn, {
    label: "catalogue",
    messages: [
      // The creative direction is about how the design carries a business (voice, photos, what a
      // page leads with); the catalogue writes products and questions, so it reads the recipe's
      // rules for them and not the direction.
      { role: "system", content: SYSTEM + designSystem(design ? { ...design, direction: null } : null) + CATALOGUE + FIRST_BUILD_HOLD_NOTE },
      { role: "user", content: `The owner's description:\n${brief}` },
    ],
    tools: toolsFor(CATALOGUE_TOOLS).filter((tool) => (tool as { function: { name: string } }).function.name !== "photo_use"),
    allowed: CATALOGUE_TOOLS,
    maxRounds: 4,
    guard: (name, args) => (name === "content_create" && !["products", "faqs"].includes(String(args.collection)) ? "Your part is the products and faqs collections only." : null),
  }).catch((error) => {
    console.error(`[webmaster] ${site.id} catalogue`, error);
    return "";
  });

  // Each writer gets the fields of its own page's section types, not the whole template's:
  // the rest is input it would never use, and prompt processing is most of a round's time.
  const allTypes = JSON.parse(sectionTypes(blockTypes)) as { type: string }[];
  const typesFor = (content: unknown) => {
    const used = new Set((Array.isArray(content) ? content : []).map((section) => String((section as { _type?: string })._type ?? "")));
    const mine = allTypes.filter((type) => used.has(type.type));
    return JSON.stringify(mine.length ? mine : allTypes);
  };
  /**
   * Write one page. The home page is the longest page of the build, so its sections are split
   * into a few contiguous groups written in parallel and joined here (merge by `_key`, remove
   * what a writer marked); every other page keeps its single writer. Every write is a draft; the
   * whole build is held as one change for the owner.
   */
  const writePage = async (page: { id: string; brief: string }, assigned: Plan) => {
    const current = pageById.get(page.id)!;
    const slug = String(current.item.slug ?? page.id);
    const sitePlan = assigned.pages.map((other) => `- ${pageById.get(other.id)?.item.slug}: ${other.brief}`).join("\n");
    const writerTools = toolsFor(WRITER_TOOLS).filter((tool) => (tool as { function: { name: string } }).function.name !== "photo_use");
    let report = "";
    let savedTitle = String(current.item.data?.title ?? slug);

    const pageBlocks = Array.isArray(current.item.data?.[BLOCKS_FIELD]) ? (current.item.data[BLOCKS_FIELD] as PageBlocks) : null;
    // Only the home page is split, and only when it has sections to spread: a short page is one
    // writer already. Two to three groups, contiguous and in the page's order.
    const groups = slug === "home" && pageBlocks && pageBlocks.length >= 3 ? partitionSections(pageBlocks, pageBlocks.length >= 5 ? 3 : 2) : null;

    // The single writer, used for every page that is not split and as the fallback for a split
    // page whose joined write the site refused: it replaces the page whole, so it can never lose a
    // section to a schema error.
    const writeWholePage = async (): Promise<string> => {
      try {
        return await runLoop(turn, {
          label: `write ${slug}`,
          messages: [
            { role: "system", content: SYSTEM + designSystem(design) + adapt(WRITER) + DESIGN_WRITER + FIRST_BUILD_HOLD_NOTE },
            {
              role: "user",
              content: `The owner's description:\n${brief}\n\nVoice for the whole site: ${assigned.voice}\n\nYour page: ${slug} (id ${page.id}; the _rev is filled in for you, send any value).\nIts brief: ${page.brief}${design ? "" : `\n\nAll pages and their briefs:\n${sitePlan}`}\n\nIts current content:\n${JSON.stringify(current.item.data)}\n\nSection types and their fields:\n${typesFor(current.item.data?.content)}`,
            },
          ],
          tools: writerTools,
          allowed: WRITER_TOOLS,
          maxRounds: 4,
          freshRev: true,
          guard: (name, args) =>
            name === "content_update" && (args.collection !== "pages" || (args.id !== page.id && args.id !== slug))
              ? `You only rewrite the page ${slug} (id ${page.id}).`
              : null,
        });
      } catch (error) {
        console.error(`[webmaster] ${site.id} write ${slug}`, error);
        return "";
      }
    };

    if (!groups) {
      report = await writeWholePage();
    } else {
      const pageKeys = new Set(pageBlocks!.map((block) => String(block._key)));
      const system = SYSTEM + designSystem(design) + adapt(GROUP_WRITER) + DESIGN_WRITER + FIRST_BUILD_HOLD_NOTE;
      const groupTools = writerTools.filter((tool) => (tool as { function: { name: string } }).function.name !== "content_update").concat(WRITE_SECTIONS_TOOL);
      const outcomes = await Promise.all(
        groups.map((group, index) =>
          runSectionWriter(turn, {
            label: `write ${slug} ${index + 1}/${groups.length}`,
            system,
            group,
            pageKeys,
            tools: groupTools,
            user: `The owner's description:\n${brief}\n\nVoice for the whole site: ${assigned.voice}\n\nYour page: ${slug} (id ${page.id}).\nIts brief: ${page.brief}${design ? "" : `\n\nAll pages and their briefs:\n${sitePlan}`}\n\nYour group is ${index + 1} of ${groups.length}: you write these sections, in this order: ${group.map((block) => String(block._key)).join(", ")}. Every one of them must be in your reply.\n\nThe whole page, for context (write only your group's sections):\n${JSON.stringify(current.item.data)}\n\nSection types and their fields:\n${typesFor(group)}`,
          }),
        ),
      );
      // Join the groups back into the one page: merge every written block by `_key`, then drop the
      // sections a writer marked for removal. A group whose writer never finished is left as it
      // is, never dropped.
      const kept: PageBlocks = [];
      const removeKeys = new Set<string>();
      const failed: string[] = [];
      let titleSet = false;
      for (const [index, outcome] of outcomes.entries()) {
        const label = `group ${index + 1} (${groups[index]!.map((block) => String(block._key)).join(", ")})`;
        if (!outcome) {
          failed.push(label);
          continue;
        }
        let groupBlocks = outcome.blocks;
        try {
          if (turn.photoSet) {
            groupBlocks = fillEmptyImages(groupBlocks, turn.photoSet, turn.usedPhotos, "") as PageBlocks;
            groupBlocks = (await resolvePhotoKeywords(groupBlocks, turn.photoSet, turn.usedPhotos, turn.database, turn.site.id)) as PageBlocks;
          }
          // Best effort: a photo the library refuses is left out of its block, and mergeBlocks
          // keeps the page's own image, so one unavailable photo never costs this writer's text.
          // Bounded as a whole: each call has its own timeout, and a library that answers every
          // call slowly must still not hold the page — the text is what the owner is waiting for.
          groupBlocks = (await withTimeout(resolvePhotosBestEffort(groupBlocks, turn.runPhoto), 45_000, "resolving this page's photos")) as PageBlocks;
        } catch (error) {
          console.error(`[webmaster] ${site.id} write ${slug} ${label} photos`, error);
          groupBlocks = outcome.blocks;
        }
        kept.push(...groupBlocks);
        outcome.removed.forEach((key) => removeKeys.add(key));
        if (outcome.title && !titleSet) {
          savedTitle = outcome.title;
          titleSet = true;
        }
        if (outcome.report.trim()) report = `${report} ${outcome.report.trim()}`.trim();
      }
      const merged = mergeBlocks(current.item.data?.[BLOCKS_FIELD], kept);
      if (merged && (kept.length || removeKeys.size)) {
        const content = merged.merged.filter((block) => !(typeof block._key === "string" && removeKeys.has(block._key)));
        try {
          const read = JSON.parse(await turn.connector.call("content_get", { collection: "pages", id: page.id })) as { _rev?: string };
          await turn.connector.call("content_update", {
            collection: "pages",
            id: page.id,
            data: { title: savedTitle, [BLOCKS_FIELD]: content },
            ...(read._rev ? { _rev: read._rev } : {}),
          });
          turn.touched.set(`pages:${page.id}`, { collection: "pages", id: page.id });
        } catch (error) {
          // The site refused the joined page (a block did not match its schema): write the whole
          // page with the single writer instead, so the home page is never left half-written.
          console.error(`[webmaster] ${site.id} write ${slug} (join)`, error);
          failed.length = 0; // the whole page was written instead, so no group was left as it was
          report = await writeWholePage();
        }
      }
      if (failed.length) report = `${report} These sections were left as they were (their writer did not finish): ${failed.join(", ")}.`.trim();
    }

    return { title: savedTitle, done: turn.touched.has(`pages:${page.id}`), report };
  };

  const writing = planned.then((assigned) => (assigned ? Promise.all(assigned.pages.map((page) => writePage(page, assigned))) : null));

  const [lookReply, , written, catalogueReply] = await Promise.all([look, planning, writing, catalogue]);
  const plan = await planned;
  if (!written || !plan) {
    await finishTurn(database, site, jwk, turn, "I couldn't plan your pages this time. Tell me about your business here and I'll build it.", author, asked);
    return;
  }
  console.log(`[webmaster] ${site.id} first build: written in ${Date.now() - started} ms`);

  // The owner's message, written from what happened rather than from the plan.
  const reports = [
    `Look and menus: ${lookReply.trim() || "no report"}`,
    `Products, services and questions (the owner edits them in Content): ${catalogueReply.trim() || "none created"}`,
    ...written.map((page) => `Page "${page.title}": ${page.done ? "rewritten" : "NOT rewritten, still the template's sample text"}. Writer's report: ${page.report.trim() || "none"}`),
    turn.runPhoto.unavailable ? "Photos: the photo library refused (hourly limit), so sections whose photo was not replaced still show the template's pictures of buildings and offices." : "",
  ].filter(Boolean);
  let reply = "";
  try {
    const answer = await modelCall<{ content: string | null }>(
      turn,
      {
        messages: [
          { role: "system", content: SYSTEM + SUMMARY + FIRST_BUILD_HOLD_NOTE },
          { role: "user", content: `The owner's description:\n${brief}\n\nThe plan:\nVoice: ${plan.voice}\n${plan.pages.map((page) => `- ${pageById.get(page.id)?.item.slug}: ${page.brief}`).join("\n")}\n\nReports:\n${reports.join("\n")}` },
        ],
        max_tokens: 4000,
      },
      "the first build's summary",
    );
    await recordUsage(database, site, answer);
    reply = answer.message.content ?? "";
  } catch (error) {
    console.error(`[webmaster] ${site.id} summary`, error);
  }
  if (!reply.trim()) reply = reports.join("\n");
  await finishTurn(database, site, jwk, turn, reply, author, asked);
}
