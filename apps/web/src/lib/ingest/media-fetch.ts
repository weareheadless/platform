/** Server-side media fetch with allow-list, SSRF/redirect guards, size cap and MIME check. */
import { mediaUrlProblem, MAX_DIRECT_UPLOAD_BYTES } from "./schema";
import type { IngestSource } from "./types";

export type MediaFetchResult =
  | { ok: true; bytes: Uint8Array; mime: string; finalUrl: string }
  | { ok: false; permanent: boolean; reason: string; retryAfterSeconds?: number };

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 20_000;

function allowedMime(value: string | null): string | null {
  const mime = (value ?? "").split(";")[0]!.trim().toLowerCase();
  return ALLOWED_MIME.has(mime) ? mime : null;
}

export async function fetchMediaBytes(
  url: string,
  source: Pick<IngestSource, "mediaAllowHosts">,
  fetcher: typeof fetch = fetch,
): Promise<MediaFetchResult> {
  let current = url;
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const urlProblem = mediaUrlProblem(current, source);
    if (urlProblem) return { ok: false, permanent: true, reason: urlProblem };
    let response: Response;
    try {
      response = await fetcher(current, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "image/jpeg, image/png, image/webp, image/avif" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, permanent: false, reason: "media_fetch_failed" };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel?.();
      if (!location) return { ok: false, permanent: true, reason: "media_redirect_without_location" };
      if (redirect === MAX_REDIRECTS) return { ok: false, permanent: true, reason: "media_too_many_redirects" };
      try {
        current = new URL(location, current).toString();
      } catch {
        return { ok: false, permanent: true, reason: "media_invalid_redirect" };
      }
      continue;
    }

    if (response.status === 429 || response.status === 408 || response.status >= 500 || response.status === 404) {
      const retryHeader = Number(response.headers.get("retry-after") ?? "");
      await response.body?.cancel?.();
      return {
        ok: false,
        permanent: false,
        reason: `media_fetch_http_${response.status}`,
        ...(Number.isFinite(retryHeader) && retryHeader >= 0 ? { retryAfterSeconds: retryHeader } : {}),
      };
    }
    if (!response.ok) {
      await response.body?.cancel?.();
      return { ok: false, permanent: true, reason: `media_fetch_http_${response.status}` };
    }
    const mime = allowedMime(response.headers.get("content-type"));
    if (!mime) {
      await response.body?.cancel?.();
      return { ok: false, permanent: true, reason: "media_type_not_allowed" };
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_DIRECT_UPLOAD_BYTES) {
      await response.body?.cancel?.();
      return { ok: false, permanent: true, reason: "media_too_large" };
    }
    if (!response.body) return { ok: false, permanent: false, reason: "media_empty_body" };
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_DIRECT_UPLOAD_BYTES) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, permanent: true, reason: "media_too_large" };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, permanent: false, reason: "media_read_failed" };
    }
    if (!total) return { ok: false, permanent: true, reason: "media_empty" };
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes, mime, finalUrl: current };
  }
  return { ok: false, permanent: true, reason: "media_too_many_redirects" };
}
