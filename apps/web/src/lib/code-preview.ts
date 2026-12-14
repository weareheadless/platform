/**
 * A sketch of the rendered change, without a build.
 *
 * The site's pages are static HTML served by its own host, so the effect of a proposed source
 * edit can be shown by swapping the strings that edit changes in that HTML and adding any CSS
 * the change needs. It is not the build — that is what the pull request's check is for — and the
 * page says so. What it buys is the thing the owner asked for: the change, immediately, instead
 * of a file and a line number.
 *
 * The rules are deliberately strict. A replacement whose `find` does not occur in the page is
 * reported, never applied, because a preview that quietly shows nothing is worse than one that
 * says it cannot preview this change. Scripts are removed from the *replacement*, so a proposal
 * cannot become a way to run code of its own; the page's own scripts stay, because the page is
 * built by them — her hero is a custom element whose shadow root only exists once its script has
 * run, and a preview with the scripts stripped showed an empty band where the hero is. The
 * document is sandboxed where it is framed, so those scripts cannot reach the app.
 */

import { rewriteUrls } from "./preview-assets";

export type PreviewSwap = {
  find: string;
  replace: string;
  /**
   * Replace every occurrence instead of insisting on exactly one. Set for a swap derived from a
   * content value: the owner's wordmark is in the header, the title, the footer and the structured
   * data, and a real rebuild changes all of them. A model-authored swap stays strict, because it
   * names one place in the HTML and a second match means it guessed.
   */
  all?: boolean;
};
export type PreviewPatch = { html?: PreviewSwap[]; css?: string };

const MAX_SWAPS = 12;
const MAX_TEXT = 4_000;
const MAX_CSS = 20_000;

/** What the model sent, or nothing at all. The tool may carry no preview. */
export function readPreview(value: unknown): PreviewPatch | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { html?: unknown; css?: unknown };
  const html: PreviewSwap[] = [];
  if (Array.isArray(raw.html)) {
    for (const entry of raw.html.slice(0, 200)) {
      if (!entry || typeof entry !== "object") continue;
      const swap = entry as { find?: unknown; replace?: unknown };
      const find = typeof swap.find === "string" ? swap.find.slice(0, MAX_TEXT) : "";
      const replace = typeof swap.replace === "string" ? swap.replace.slice(0, MAX_TEXT) : "";
      // A swap that changes nothing is not a change: it is the model naming where the change is.
      // It used to count as a required swap, so a look change carried by CSS alone (the words are
      // the same, the rule is not) reported a miss and the frame said it could not be drawn.
      if (!find || find === replace) continue;
      html.push({ find, replace });
      if (html.length >= MAX_SWAPS) break;
    }
  }
  const css = typeof raw.css === "string" && raw.css.trim() ? raw.css.slice(0, MAX_CSS) : undefined;
  return html.length || css ? { html, css } : null;
}

function withoutScripts(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    // An inline handler is a script with a different spelling.
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "");
}

/**
 * The live page with the proposal applied.
 *
 * `base` is the site's own origin, so the page's relative stylesheets, images and fonts resolve
 * while the document itself is served from our app.
 */
export function patchPage(
  html: string,
  patch: PreviewPatch,
  base: string,
  /** Where this change's assets are proxied (lib/preview-assets.ts); omitted, the page's own. */
  proxy?: string,
  /** The exact stored review this sketch belongs to, carried on proxied asset URLs. */
  reviewId?: string | null,
): { html: string; misses: string[]; applied: number } {
  const misses: string[] = [];
  let applied = 0;
  let page = html;

  for (const swap of patch.html ?? []) {
    const count = page.split(swap.find).length - 1;
    if (count === 0 || (!swap.all && count !== 1)) {
      misses.push(swap.find);
      continue;
    }
    /* The model wrote the replacement, and a proposal is not a script host. */
    const replace = withoutScripts(swap.replace);
    page = swap.all ? page.split(swap.find).join(replace) : page.replace(swap.find, () => replace);
    applied += 1;
  }

  const origin = base.replace(/\/+$/, "");
  const head = `<base href="${origin}/"><meta name="robots" content="noindex">`;
  page = /<base\b[^>]*>/i.test(page) ? page.replace(/<base\b[^>]*>/i, head) : page.replace(/<head\b[^>]*>/i, (tag) => `${tag}${head}`);
  if (patch.css) page = page.replace(/<\/head>/i, `<style>${patch.css}</style></head>`);
  // Fonts and stylesheets go through our own origin, which answers with CORS: an opaque origin
  // (the sandbox) is refused a font by her host otherwise, and the header fell back to another face.
  if (proxy) page = rewriteUrls(page, proxy, reviewId);
  return { html: page, misses, applied };
}

/**
 * Whether the change is on the page at all.
 *
 * A look change is drawn by its CSS: the words it names are the same words, only set differently,
 * so a swap that changes nothing is not a requirement. A change with no CSS needs one of its swaps
 * to land. Nothing landing means the honest answer is "this cannot be drawn", never the untouched
 * live page under a Preview flag.
 */
export function drawable(patch: PreviewPatch, applied: number): boolean {
  return Boolean(patch.css?.trim()) || applied > 0;
}
