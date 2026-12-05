/** The collector's bearer token, compared in constant time over digests. */
async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function sha256Hex(value: string): Promise<string> {
  return [...(await digest(value))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function authorizedIngest(request: Request, expected: string | undefined): Promise<boolean> {
  const header = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!expected || !header) return false;
  const a = await digest(header);
  const b = await digest(expected);
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}
