/**
 * Photos the owner sends during the intake.
 *
 * They arrive before the site exists, so they are kept in the snapshots bucket under
 * `owner-media/<profileId>/` until the site is made. Then the first build puts each one into the
 * site's own media library and hands the writer the exact value an image field takes, so an
 * owner's photo of their shop is never replaced by a stock photo of someone else's.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";

import type { ProfilePhoto } from "./profile";
import { mcp } from "./webmaster";
import { siteMcpToken, type SiteRow } from "./sites";
import type { D1Database } from "./d1";

/** Photos are read by a person on a phone and a browser on a laptop; this is plenty. */
const MAX_BYTES = 6 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

type Bucket = {
  put(key: string, value: ArrayBuffer, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<unknown>;
};

async function bucket(): Promise<Bucket> {
  const { env } = await getCloudflareContext({ async: true });
  const found = (env as unknown as { SITE_SNAPSHOTS?: Bucket }).SITE_SNAPSHOTS;
  if (!found) throw new Error("The SITE_SNAPSHOTS binding is missing");
  return found;
}

const extension = (type: string, name: string): string => {
  const fromName = name.match(/\.(jpe?g|png|webp|avif)$/i)?.[0]?.toLowerCase();
  if (fromName) return fromName;
  return { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/avif": ".avif" }[type] ?? ".jpg";
};

/** Store one upload and describe it. Throws with a sentence the owner can act on. */
export async function storeOwnerPhoto(profileId: string, file: File, alt: string | null): Promise<ProfilePhoto> {
  if (!ALLOWED.has(file.type)) throw new Error("That file is not a photo we can use. Send a JPG, PNG, WebP or AVIF.");
  if (file.size > MAX_BYTES) throw new Error("That photo is larger than 6 MB. Send a smaller one, or a phone-sized version.");
  if (!file.size) throw new Error("That file is empty.");
  const key = `owner-media/${profileId}/${crypto.randomUUID()}${extension(file.type, file.name)}`;
  await (await bucket()).put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  return {
    key,
    filename: (file.name || `photo${extension(file.type, file.name)}`).slice(0, 120),
    contentType: file.type,
    size: file.size,
    alt: alt?.trim().slice(0, 300) || null,
  };
}

export async function deleteOwnerPhoto(photo: ProfilePhoto): Promise<void> {
  await (await bucket()).delete(photo.key).catch((error) => console.error("[media] delete", photo.key, error));
}

/** One upload, as the site's media library wants it. */
type UploadedMedia = { id?: string; storageKey?: string; url?: string; width?: number; height?: number; filename?: string; mimeType?: string };

async function uploadOne(site: SiteRow, token: string, photo: ProfilePhoto): Promise<UploadedMedia | null> {
  const stored = await (await bucket()).get(photo.key);
  if (!stored) return null;
  const bytes = new Uint8Array(await stored.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const result = (await mcp(site.url, token, "tools/call", {
    name: "media_upload",
    arguments: {
      filename: photo.filename,
      contentType: photo.contentType,
      base64: btoa(binary),
      ...(photo.alt ? { alt: photo.alt } : {}),
    },
  })) as { content?: { text?: string }[]; isError?: boolean };
  const text = (result.content ?? []).map((part) => part.text ?? "").join("");
  if (result.isError) throw new Error(text.slice(0, 300));
  const parsed = JSON.parse(text) as { item?: UploadedMedia } & UploadedMedia;
  return parsed.item ?? parsed;
}

/**
 * Put this site's owner photos into its media library, and describe them for the writer.
 *
 * Returns the lines the build adds to its brief: the exact object an image field takes, because a
 * writer that has to guess the shape keeps the template's photo instead.
 */
export async function uploadOwnerPhotos(database: D1Database, site: SiteRow, photos: ProfilePhoto[]): Promise<string> {
  if (!photos.length) return "";
  const token = await siteMcpToken(database, site.id);
  if (!token) return "";
  const lines: string[] = [];
  for (const photo of photos) {
    try {
      const media = await uploadOne(site, token, photo);
      if (!media?.id) continue;
      try {
        const { env } = await getCloudflareContext({ async: true });
        const queue = (env as unknown as { SITE_JOBS?: { send(body: unknown): Promise<unknown> } }).SITE_JOBS;
        if (queue) await queue.send({ kind: "media-analysis", siteId: site.id, mediaId: media.id });
        else console.error(`[media] ${site.id}/${media.id} analysis enqueue unavailable: SITE_JOBS binding missing`);
      } catch (error) {
        console.error(`[media] ${site.id}/${media.id} analysis enqueue failed`, error);
      }
      const value = {
        provider: "local",
        id: media.id,
        alt: photo.alt ?? photo.filename,
        mimeType: media.mimeType ?? photo.contentType,
        filename: media.filename ?? photo.filename,
        ...(media.width && media.height ? { width: media.width, height: media.height } : {}),
        meta: { storageKey: media.storageKey ?? "" },
      };
      lines.push(`- ${photo.alt ?? photo.filename}: ${JSON.stringify(value)}`);
    } catch (error) {
      console.error(`[media] ${site.id} could not upload ${photo.key}`, error);
    }
  }
  if (!lines.length) return "";
  return `\n\nPHOTOS THE OWNER SENT (already in this site's media library — use these first for anything that shows the business: the shop, the work, the products. An image field takes the value exactly as written here):\n${lines.join("\n")}`;
}
