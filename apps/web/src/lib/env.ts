import { getCloudflareContext } from "@opennextjs/cloudflare";

type SecretBinding = { get(): Promise<unknown> };

/**
 * Worker configuration, read from the binding context.
 *
 * Vars, classic Worker secrets (`wrangler secret put`, `.dev.vars`) and Secrets Store bindings all
 * appear on the binding context's `env`. `process.env` is a fallback for tests and local dev
 * only: on a Worker it is populated from deployed `vars`, not secrets, so relying on it there
 * silently loses a secret. That failure already cost this project a dead MCP release.
 */
export async function config(): Promise<Record<string, unknown>> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return env as unknown as Record<string, unknown>;
  } catch {
    return process.env as unknown as Record<string, unknown>;
  }
}

/**
 * The one accessor for every Worker setting and secret: a plain string (var or classic Worker
 * secret) or a Secrets Store binding exposing `get()`. A binding wins when present, so each
 * secret can move to the store independently and roll back by removing its binding.
 */
export async function setting(name: string): Promise<string | undefined> {
  const env = await config();
  const value = env[name];
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as SecretBinding).get === "function") {
    const resolved = await (value as SecretBinding).get();
    return typeof resolved === "string" ? resolved : undefined;
  }
  const fallback = process.env[name];
  return typeof fallback === "string" ? fallback : undefined;
}

export async function requireSetting(name: string): Promise<string> {
  const value = await setting(name);
  if (!value) throw new Error(`${name} is not configured on the Worker`);
  return value;
}

/** Backwards-compatible name for the same single accessor. */
export const secretSetting = setting;
