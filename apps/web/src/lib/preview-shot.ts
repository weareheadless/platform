/**
 * What the change actually looks like, so the assistant can see its own work.
 *
 * A person changing a page looks at it. The assistant proposed a rule and answered from the diff —
 * and the owner's site went out with the header in the wrong face and no hero, because a preview
 * is not a picture of anything until something renders it. The browser is the one thing the turn
 * was missing, and the account already has one: Cloudflare Browser Rendering (the `BROWSER`
 * binding, @cloudflare/puppeteer, ~4 s a shot).
 *
 * The page is rendered at the site's own address: the first request — the document only — is
 * answered with the patched HTML, and every other request goes to the site as it normally would.
 * So the document's origin is the site's, its fonts and scripts are same-origin, and the picture
 * is the site as a reader sees it, not a facsimile of it.
 *
 * A whole-page shot at 1280×800 shows a 90-pixel header as a smudge, and the owner kept getting
 * "it's a long line now" for a line that was not long. So the picture is the region the change
 * names (the selectors in its CSS), rendered at 2×, with the measurements beside it: the width each
 * element actually took, so "spans the name" is a number and not an opinion.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import puppeteer from "@cloudflare/puppeteer";

export type PreviewShot = { label: string; dataUrl: string; };

type Browser = Awaited<ReturnType<typeof puppeteer.launch>>;

const VIEWS: { name: string; width: number; height: number; phone: boolean }[] = [
  { name: "desktop", width: 1280, height: 800, phone: false },
  { name: "phone", width: 390, height: 844, phone: true },
];

/** How long the page is given to settle before it is photographed (the hero animates in). */
const SETTLE_MS = 2_500;
/** Room around the region, so the picture shows what it sits inside. */
const PAD = 28;

type Box = { selector: string; x: number; right: number; width: number; height: number; top: number };

async function browserBinding(): Promise<Browser | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const binding = (env as unknown as { BROWSER?: never }).BROWSER;
    if (!binding) return null;
    return await puppeteer.launch(binding);
  } catch (error) {
    console.error("[preview-shot] no browser", error);
    return null;
  }
}

/** Every selector the change's CSS names. A class, an id or a descendant of one. */
export function selectorsOf(css: string): string[] {
  const found = new Set<string>();
  for (const match of css.matchAll(/([^{}]+)\{/g)) {
    for (const part of match[1]!.split(",")) {
      const selector = part.trim().replace(/\/\*[\s\S]*?\*\//g, "").trim();
      if (!selector || selector.startsWith("@")) continue;
      found.add(selector);
    }
  }
  return [...found].slice(0, 12);
}

/** The measurements, in the words a person would use: where it sits and how wide it is. */
function report(boxes: Box[], viewport: { width: number }): string {
  if (!boxes.length) return "The selectors in the change matched nothing on the page as it is served.";
  return boxes
    .map((box) => `${box.selector}: x ${box.x}→${box.right} (${box.width} px wide, ${box.height} px tall)`)
    .join("; ")
    .concat(` — viewport ${viewport.width} px.`);
}

/**
 * Photograph the page at `pageUrl`.
 *
 * `html` is the document to answer that address with, when the caller has one — the older lane,
 * where the live page is fetched and a change's swap applied to it. `null` means the address is the
 * document: the browser follows the URL itself, which is how the frame the owner is looking at is
 * photographed, assets and all.
 *
 * `focus` is the CSS the change added: its selectors are measured, and the picture is their
 * region at 2×. Without focus the viewport is photographed, which is still better than no picture.
 *
 * `[]` on any failure: a picture that could not be taken is not a reason to fail a turn that has
 * already made a change.
 */
export async function shootPreview(
  pageUrl: string,
  html: string | null,
  focus: string[] = [],
  options: { settleMs?: number } = {},
): Promise<PreviewShot[]> {
  const browser = await browserBinding();
  if (!browser) return [];
  const settle = options.settleMs ?? (html === null ? 3_500 : SETTLE_MS);
  const shots: PreviewShot[] = [];
  try {
    for (const view of VIEWS) {
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: view.width, height: view.height, deviceScaleFactor: 2, isMobile: view.phone, hasTouch: view.phone });
        if (html !== null) {
          // The document is ours; everything it asks for is the site's own, unchanged.
          await page.setRequestInterception(true);
          page.on("request", (request) => {
            if (request.isNavigationRequest() && request.url() === pageUrl) {
              void request.respond({ status: 200, contentType: "text/html; charset=utf-8", body: html });
              return;
            }
            void request.continue();
          });
        }
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
        await new Promise((resolve) => setTimeout(resolve, settle));

        const boxes = focus.length
          ? ((await page.evaluate((wanted: string[]) => {
              const found: { selector: string; x: number; right: number; width: number; height: number; top: number }[] = [];
              for (const selector of wanted) {
                let nodes: Element[] = [];
                try {
                  nodes = [...document.querySelectorAll(selector)].slice(0, 4);
                } catch {
                  nodes = [];
                }
                for (const node of nodes) {
                  const rect = node.getBoundingClientRect();
                  if (rect.width < 2 || rect.height < 2) continue;
                  found.push({
                    selector,
                    x: Math.round(rect.x),
                    right: Math.round(rect.right),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                    top: Math.round(rect.top),
                  });
                }
              }
              return found;
            }, focus)) as Box[])
          : [];

        /* The region the change is about, padded and kept inside the page. A change with no
           measurable selector still gets the top of the page, which is where a header lives. */
        let clip: { x: number; y: number; width: number; height: number } | undefined;
        if (boxes.length) {
          const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - PAD);
          const right = Math.min(view.width, Math.max(...boxes.map((box) => box.right)) + PAD);
          const top = Math.max(0, Math.min(...boxes.map((box) => box.top)) - PAD);
          const bottom = Math.min(view.height, Math.max(...boxes.map((box) => box.top + box.height)) + PAD);
          if (right - left > 8 && bottom - top > 8) clip = { x: left, y: top, width: right - left, height: bottom - top };
        }

        const image = (await page.screenshot({ type: "jpeg", quality: 82, clip, captureBeyondViewport: false })) as Uint8Array;
        shots.push({
          label: `The page with your change, rendered at ${view.width}×${view.height} (${view.name}), ${
            clip ? `close up on the change (${focus.join(", ")})` : "whole viewport"
          }. Measured: ${report(boxes, view)}`,
          dataUrl: `data:image/jpeg;base64,${Buffer.from(image).toString("base64")}`,
        });
      } catch (error) {
        console.error(`[preview-shot] ${view.name} shot failed`, error);
      } finally {
        await page.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return shots;
}
