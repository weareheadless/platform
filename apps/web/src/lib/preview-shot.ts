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
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import puppeteer from "@cloudflare/puppeteer";

export type PreviewShot = { label: string; dataUrl: string };

type Browser = Awaited<ReturnType<typeof puppeteer.launch>>;

const VIEWS: { name: string; width: number; height: number; phone: boolean }[] = [
  { name: "desktop", width: 1280, height: 800, phone: false },
  { name: "phone", width: 390, height: 844, phone: true },
];

/** How long the page is given to settle before it is photographed (the hero animates in). */
const SETTLE_MS = 2_500;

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

/**
 * Photograph the page at `pageUrl`, with `html` served as that address's document.
 *
 * `null` on any failure: a picture that could not be taken is not a reason to fail a turn that has
 * already made a change.
 */
export async function shootPreview(pageUrl: string, html: string): Promise<PreviewShot[]> {
  const browser = await browserBinding();
  if (!browser) return [];
  const shots: PreviewShot[] = [];
  try {
    for (const view of VIEWS) {
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: view.width, height: view.height, deviceScaleFactor: 1, isMobile: view.phone, hasTouch: view.phone });
        // The document is ours; everything it asks for is the site's own, unchanged.
        await page.setRequestInterception(true);
        page.on("request", (request) => {
          if (request.isNavigationRequest() && request.url() === pageUrl) {
            void request.respond({ status: 200, contentType: "text/html; charset=utf-8", body: html });
            return;
          }
          void request.continue();
        });
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        const image = (await page.screenshot({ type: "jpeg", quality: 80, fullPage: false })) as Uint8Array;
        shots.push({
          label: `The page with your change, rendered at ${view.width}×${view.height} (${view.name}):`,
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
