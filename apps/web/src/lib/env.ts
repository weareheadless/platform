import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Worker configuration, read from the binding context.
 *
 * Secrets and vars live on the Worker (`wrangler secret put`, `vars` in wrangler.jsonc) and on
 * the dev server in `.dev.vars`. `process.env` is a fallback for tests only: on a Worker it is
 * populated from the deployed `vars`, not from secrets, so relying on it there silently loses a
 * secret. That failure already cost this project a dead MCP release.
 */
export async function config(): Promise<Record<string, string | undefined>> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return env as unknown as Record<string, string | undefined>;
  } catch {
    return process.env as unknown as Record<string, string | undefined>;
  }
}

export async function setting(name: string): Promise<string | undefined> {
  const env = await config();
  return env[name] ?? process.env[name];
}

export async function requireSetting(name: string): Promise<string> {
  const value = await setting(name);
  if (!value) throw new Error(`${name} is not configured on the Worker`);
  return value;
}


/**
 * A Worker secret that may be a plain string (dev/test) or a Secrets Store
 * binding. The store binding exposes `get()` and holds the value in the store;
 * `process.env` is again only the local/test fallback.
 */
export async function secretSetting(name: string): Promise<string | undefined> {
  const env = (await config()) as Record<string, unknown>;
  const value = env[name];
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { get?: unknown }).get === "function") {
    const resolved = await (value as { get(): Promise<unknown> }).get();
    return typeof resolved === "string" ? resolved : undefined;
  }
  const fallback = process.env[name];
  return typeof fallback === "string" ? fallback : undefined;
}
