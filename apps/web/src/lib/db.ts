import { getCloudflareContext } from "@opennextjs/cloudflare";

import type { D1Database, D1PreparedStatement } from "./d1";

export async function db(): Promise<D1Database> {
  const { env } = await getCloudflareContext({ async: true });
  const database = (env as { DB?: D1Database }).DB;
  if (!database) throw new Error("The DB binding is missing from the Worker configuration");
  return database;
}

export async function all<T>(statement: D1PreparedStatement): Promise<T[]> {
  const result = await statement.all<T>();
  return result.results;
}

export async function first<T>(statement: D1PreparedStatement): Promise<T | null> {
  return statement.first<T>();
}

/** ISO timestamp, second precision, UTC — the shape every table stores. */
export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}
