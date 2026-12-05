/**
 * Photos for the webmaster, from Unsplash, following its API guidelines
 * (help.unsplash.com/en/articles/2511245): a used photo is shown from the address the API
 * returned (hotlinked, never copied), its download_location is pinged when it is chosen, and
 * the site credits the photographer and Unsplash with links (the template's
 * PhotoCredit, from the value's meta).
 */
import { setting } from "./env";

type UnsplashPhoto = {
  id: string;
  width: number;
  height: number;
  color: string | null;
  description: string | null;
  alt_description: string | null;
  blur_hash?: string | null;
  urls: { raw: string };
  links: { download_location: string; html: string };
  user: { name: string; links: { html: string } };
};

const API = "https://api.unsplash.com";
const UTM = "utm_source=weareheadless&utm_medium=referral";

export const PHOTO_TOOLS = [
  {
    type: "function",
    function: {
      name: "photo_search",
      description:
        "Search free stock photos (Unsplash). Returns up to 8 photos with their ids, and shows you each photo as a small image right after, so you can look at them and choose. Use English keywords that describe what should be in the photo (e.g. 'sourdough bread on wooden table').",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          orientation: { type: "string", enum: ["landscape", "portrait", "squarish"], description: "Default landscape" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "photo_use",
      description:
        "Choose a photo found with photo_search. Returns the value to put in an image field (for example a section's \"image\"), and for a custom section an image address and the credit HTML to place next to it. Give alt text in the site's language describing the photo.",
      parameters: {
        type: "object",
        properties: { photo_id: { type: "string" }, alt: { type: "string" } },
        required: ["photo_id", "alt"],
      },
    },
  },
] as const;

export const PHOTO_TOOL_NAMES = new Set<string>(PHOTO_TOOLS.map((tool) => tool.function.name));

class PhotosUnavailable extends Error {}

const UNAVAILABLE =
  "Error: photos are unavailable right now (the photo library's hourly limit is reached). Don't search again in this turn: keep the images that are there and finish the text.";

async function unsplash<T>(key: string, path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { headers: { authorization: `Client-ID ${key}`, "accept-version": "v1" } });
  const text = response.ok ? "" : await response.text();
  if (response.status === 429 || (response.status === 403 && /rate limit/i.test(text))) throw new PhotosUnavailable(text.slice(0, 200));
  if (!response.ok) throw new Error(`Unsplash ${response.status}: ${text.slice(0, 200)}`);
  return (await response.json()) as T;
}

export type PhotoResult = { text: string; images?: { label: string; dataUrl: string }[] };

/** Small previews for the model to look at: about 320 px wide, a few KB each. */
const PREVIEW_WIDTH = 320;

async function preview(photo: UnsplashPhoto): Promise<string | null> {
  const separator = photo.urls.raw.includes("?") ? "&" : "?";
  const response = await fetch(`${photo.urls.raw}${separator}w=${PREVIEW_WIDTH}&q=60&fm=jpg`).catch(() => null);
  if (!response?.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * One webmaster turn's photo tools. Search results are kept so using one costs no lookup.
 * Once the photo library refuses for its rate limit, every later call of the turn says so at
 * once (`unavailable` is then true), so no loop spends its steps searching again.
 */
export async function photoTools() {
  const key = await setting("UNSPLASH_ACCESS_KEY");
  const seen = new Map<string, UnsplashPhoto>();
  const state = { unavailable: false };

  const run = async (name: string, args: Record<string, unknown>): Promise<PhotoResult> => {
    if (state.unavailable) return { text: UNAVAILABLE };
    try {
      return await runOne(name, args);
    } catch (error) {
      if (!(error instanceof PhotosUnavailable)) throw error;
      state.unavailable = true;
      return { text: UNAVAILABLE };
    }
  };
  return Object.assign(run, { get unavailable() { return state.unavailable; } });

  async function runOne(name: string, args: Record<string, unknown>): Promise<PhotoResult> {
    if (!key) return { text: "Error: photos are not available on this site yet." };
    if (name === "photo_search") {
      const query = String(args.query ?? "").slice(0, 120);
      const orientation = ["landscape", "portrait", "squarish"].includes(String(args.orientation)) ? String(args.orientation) : "landscape";
      const found = await unsplash<{ results: UnsplashPhoto[] }>(
        key,
        `/search/photos?query=${encodeURIComponent(query)}&per_page=8&orientation=${orientation}&content_filter=high`,
      );
      for (const photo of found.results) seen.set(photo.id, photo);
      const previews = await Promise.all(found.results.map(preview));
      return {
        text: JSON.stringify(
          found.results.map((p) => ({ photo_id: p.id, description: p.alt_description ?? p.description ?? "", width: p.width, height: p.height, photographer: p.user.name })),
        ),
        images: found.results.flatMap((p, index) => (previews[index] ? [{ label: `photo_id ${p.id} (search "${query}")`, dataUrl: previews[index]! }] : [])),
      };
    }

    // photo_use
    const id = String(args.photo_id ?? "");
    const photo = seen.get(id) ?? (await unsplash<UnsplashPhoto>(key, `/photos/${encodeURIComponent(id)}`));
    const alt = String(args.alt ?? photo.alt_description ?? "").slice(0, 300);
    // Required by Unsplash when a photo is chosen.
    await fetch(photo.links.download_location, { headers: { authorization: `Client-ID ${key}` } }).catch(() => undefined);
    const separator = photo.urls.raw.includes("?") ? "&" : "?";
    const profile = `${photo.user.links.html}?${UTM}`;
    const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    return {
      text: JSON.stringify({
        // Shown from Unsplash by the template's "unsplash" media provider, which also credits it.
        image_field_value: {
          provider: "unsplash",
          id: photo.id,
          // Not "src": EmDash shows a value with a src as it is; the provider sizes meta.raw.
          previewUrl: `${photo.urls.raw}${separator}w=400&q=60&auto=format&fit=max`,
          filename: `unsplash-${photo.id}.jpg`,
          mimeType: "image/jpeg",
          width: photo.width,
          height: photo.height,
          alt,
          caption: `Photo by ${photo.user.name} on Unsplash`,
          dominantColor: photo.color ?? undefined,
          ...(photo.blur_hash ? { blurhash: photo.blur_hash } : {}),
          meta: { raw: photo.urls.raw, photographer: photo.user.name, photographerUrl: photo.user.links.html, photoUrl: photo.links.html },
        },
        for_custom_section: {
          src: `${photo.urls.raw}${separator}w=1600&q=40&auto=format,compress&fit=max`,
          credit_html: `<p class="photo-credit">Photo by <a href="${escape(profile)}" rel="noopener" target="_blank">${escape(photo.user.name)}</a> on <a href="https://unsplash.com/?${UTM}" rel="noopener" target="_blank">Unsplash</a></p>`,
        },
      }),
    };
  }
}
