/**
 * Photos for the webmaster: search Unsplash, then copy the chosen photo into the site's own
 * media library so the site never depends on Unsplash. Unsplash's API rules: ping the
 * photo's download_location when it is used, and credit the photographer (kept as the
 * media caption).
 */
import { setting } from "./env";

type UnsplashPhoto = {
  id: string;
  width: number;
  height: number;
  color: string | null;
  description: string | null;
  alt_description: string | null;
  urls: { raw: string };
  links: { download_location: string; html: string };
  user: { name: string; links: { html: string } };
};

const API = "https://api.unsplash.com";
const WIDTH = 2400;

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
        "Copy a photo found with photo_search into the site's media library. Returns the value to put in an image field (for example a section's \"image\"). Give alt text in the site's language describing the photo.",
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
export async function photoTools(callMcp: (name: string, args: Record<string, unknown>) => Promise<string>) {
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
    // Required by Unsplash when a photo is used.
    await fetch(photo.links.download_location, { headers: { authorization: `Client-ID ${key}` } }).catch(() => undefined);
    const separator = photo.urls.raw.includes("?") ? "&" : "?";
    const image = await fetch(`${photo.urls.raw}${separator}w=${WIDTH}&q=80&fm=jpg&fit=max`);
    if (!image.ok) throw new Error(`photo download ${image.status}`);
    const bytes = new Uint8Array(await image.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const credit = `Photo by ${photo.user.name} on Unsplash`;
    const uploaded = JSON.parse(
      await callMcp("media_upload", { filename: `unsplash-${photo.id}.jpg`, base64: btoa(binary), contentType: "image/jpeg", alt, caption: credit }),
    ) as { item?: Record<string, unknown> } & Record<string, unknown>;
    const item = (uploaded.item ?? uploaded) as { id: string; storageKey: string; width?: number; height?: number; filename?: string };
    const width = Math.min(WIDTH, photo.width);
    const height = Math.round((photo.height * width) / photo.width);
    // The exact shape an image field stores.
    return { text: JSON.stringify({
      image_field_value: {
        id: item.id,
        provider: "local",
        filename: item.filename ?? `unsplash-${photo.id}.jpg`,
        mimeType: "image/jpeg",
        width: item.width ?? width,
        height: item.height ?? height,
        alt,
        meta: { storageKey: item.storageKey, caption: credit, blurhash: null, dominantColor: photo.color },
      },
    }) };
  }
}
