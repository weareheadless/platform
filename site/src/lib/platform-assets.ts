/**
 * Platform-only R2 multipart storage for staged front assets (docs/STAGED-ASSETS.md).
 *
 * The container never reaches R2 and the dashboard has no per-site bucket binding; the site's
 * own Worker holds the `MEDIA` binding for its bucket, so the dashboard's authenticated calls
 * land here and stream directly into R2. Every key is a blob key (`assets/<64-hex>`); nothing
 * under a media key can be written, read or completed through this route.
 */

export const BLOB_KEY = /^assets\/[0-9a-f]{64}$/;

type R2UploadedPart = { partNumber: number; etag: string };
type R2MultipartUpload = {
	uploadId: string;
	uploadPart(partNumber: number, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob): Promise<R2UploadedPart>;
	complete(parts: R2UploadedPart[]): Promise<{ size?: number }>;
	abort(): Promise<void>;
};
type R2BucketLike = {
	createMultipartUpload(key: string): Promise<{ uploadId: string } & R2MultipartUpload>;
	resumeMultipartUpload(key: string, uploadId: string): R2MultipartUpload;
};

const json = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function cleanKey(value: unknown): string | null {
	const key = typeof value === "string" ? value.trim() : "";
	return BLOB_KEY.test(key) ? key : null;
}

function cleanUploadId(value: unknown): string | null {
	const id = typeof value === "string" ? value.trim() : "";
	// R2 multipart upload ids are opaque and long (measured 343 characters on the site bucket).
	return id && id.length <= 2048 && /^[A-Za-z0-9._~+/=-]+$/.test(id) ? id : null;
}

export async function handlePlatformAssets(request: Request, bucket: R2BucketLike | undefined, pathname: string): Promise<Response> {
	if (!bucket) return json({ error: "storage_not_configured" }, 500);
	const url = new URL(request.url);
	const action = url.searchParams.get("action") ?? "";
	const method = request.method.toUpperCase();
	if (pathname !== "/wh-site-assets/multipart") return json({ error: "not_found" }, 404);

	if (action === "create") {
		if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
		let raw: unknown;
		try {
			raw = await request.json();
		} catch {
			return json({ error: "invalid_json" }, 400);
		}
		const key = cleanKey((raw as { key?: unknown })?.key);
		if (!key) return json({ error: "invalid_key" }, 400);
		try {
			const upload = await bucket.createMultipartUpload(key);
			return json({ ok: true, uploadId: upload.uploadId, key });
		} catch {
			return json({ error: "multipart_create_failed" }, 502);
		}
	}

	if (action === "part") {
		if (method !== "PUT" && method !== "POST") return json({ error: "method_not_allowed" }, 405);
		const key = cleanKey(url.searchParams.get("key"));
		const uploadId = cleanUploadId(url.searchParams.get("uploadId"));
		const partNumber = Number(url.searchParams.get("partNumber"));
		if (!key) return json({ error: "invalid_key" }, 400);
		if (!uploadId) return json({ error: "invalid_upload_id" }, 400);
		if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) return json({ error: "invalid_part" }, 400);
		if (!request.body) return json({ error: "missing_body" }, 400);
		// R2's Workers binding requires a fixed-length stream for a part. The incoming request body
		// keeps that length from Content-Length; piping it through TransformStream would erase the
		// known length and make R2 reject the upload. Only buffer when no length was declared.
		const declaredHeader = request.headers.get("content-length");
		if (declaredHeader !== null && !/^\d+$/.test(declaredHeader.trim())) {
			return json({ error: "invalid_content_length" }, 400);
		}
		const declared = declaredHeader === null ? null : Number(declaredHeader.trim());
		if (declared !== null && declared <= 0) return json({ error: "invalid_content_length" }, 400);
		try {
			const upload = bucket.resumeMultipartUpload(key, uploadId);
			if (declared !== null) {
				const part = await upload.uploadPart(partNumber, request.body);
				return json({ ok: true, partNumber, etag: part.etag, size: declared });
			}
			const buffered = await request.arrayBuffer();
			const part = await upload.uploadPart(partNumber, buffered);
			return json({ ok: true, partNumber, etag: part.etag, size: buffered.byteLength });
		} catch {
			return json({ error: "part_upload_failed" }, 502);
		}
	}

	if (action === "complete" || action === "abort") {
		if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
		let raw: unknown;
		try {
			raw = await request.json();
		} catch {
			return json({ error: "invalid_json" }, 400);
		}
		const body = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
		const key = cleanKey(body.key);
		const uploadId = cleanUploadId(body.uploadId);
		if (!key) return json({ error: "invalid_key" }, 400);
		if (!uploadId) return json({ error: "invalid_upload_id" }, 400);
		const upload = bucket.resumeMultipartUpload(key, uploadId);
		if (action === "abort") {
			try {
				await upload.abort();
				return json({ ok: true, aborted: true });
			} catch {
				return json({ error: "multipart_abort_failed" }, 502);
			}
		}
		const list = body.parts;
		if (!Array.isArray(list) || list.length === 0 || list.length > 10_000) return json({ error: "invalid_parts" }, 400);
		const parts: R2UploadedPart[] = [];
		const seen = new Set<number>();
		for (const item of list) {
			if (!item || typeof item !== "object" || Array.isArray(item)) return json({ error: "invalid_parts" }, 400);
			const entry = item as Record<string, unknown>;
			const partNumber = entry.partNumber;
			const etag = typeof entry.etag === "string" ? entry.etag.trim() : "";
			if (!Number.isInteger(partNumber) || (partNumber as number) < 1 || (partNumber as number) > 10_000 || !etag || etag.length > 512) {
				return json({ error: "invalid_parts" }, 400);
			}
			if (seen.has(partNumber as number)) return json({ error: "invalid_parts" }, 400);
			seen.add(partNumber as number);
			parts.push({ partNumber: partNumber as number, etag });
		}
		parts.sort((a, b) => a.partNumber - b.partNumber);
		try {
			const object = await upload.complete(parts);
			return json({ ok: true, size: typeof object?.size === "number" ? object.size : null });
		} catch {
			return json({ error: "multipart_complete_failed" }, 502);
		}
	}

	return json({ error: "unknown_action" }, 400);
}
