/**
 * The few Cloudflare API calls that create, update and delete a hosted site.
 *
 * Plain fetch, so the same code runs on the app Worker and in Node scripts on the box.
 */
export type CloudflareAccount = { accountId: string; apiToken: string };

export class CloudflareError extends Error {
	readonly status: number;
	readonly codes: number[];
	constructor(message: string, status: number, codes: number[]) {
		super(message);
		this.status = status;
		this.codes = codes;
	}
}

type Envelope<T> = { success: boolean; result: T; errors?: { code: number; message: string }[] };

export function cloudflare(account: CloudflareAccount) {
	const root = "https://api.cloudflare.com/client/v4";
	const base = `${root}/accounts/${account.accountId}`;

	async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
		const isForm = typeof FormData !== "undefined" && body instanceof FormData;
		const raw = body === undefined || isForm || typeof body === "string" || body instanceof Uint8Array || body instanceof ArrayBuffer;
		// Zone-level calls (custom hostnames, DNS, list zones) address the zone, not the account:
		// /zones/<id>/… and the /zones?name=… list both live under the API root.
		const isZone = path.startsWith("/zones/") || path === "/zones" || path.startsWith("/zones?");
		const response = await fetch(`${isZone ? root : base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${account.apiToken}`,
				...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
				...headers,
			},
			body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
		});
		const text = await response.text();
		let envelope: Envelope<T> | null = null;
		try {
			envelope = JSON.parse(text) as Envelope<T>;
		} catch {
			// R2 object reads and a few others are not enveloped.
		}
		if (!response.ok || (envelope && envelope.success === false)) {
			const errors = envelope?.errors ?? [];
			throw new CloudflareError(
				`${method} ${path} → ${response.status}: ${errors.map((e) => `${e.code} ${e.message}`).join("; ") || text.slice(0, 300)}`,
				response.status,
				errors.map((e) => e.code),
			);
		}
		return (envelope ? envelope.result : (text as unknown)) as T;
	}

	return {
		call,
		/** Calls an assets endpoint with the upload-session JWT instead of the account token. */
		async withJwt<T>(path: string, jwt: string, body: FormData): Promise<T> {
			const response = await fetch(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body });
			const envelope = (await response.json()) as Envelope<T>;
			if (!response.ok || !envelope.success) {
				throw new CloudflareError(`POST ${path} → ${response.status}: ${JSON.stringify(envelope.errors)}`, response.status, []);
			}
			return envelope.result;
		},
	};
}

export type Cloudflare = ReturnType<typeof cloudflare>;
