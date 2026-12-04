import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { setting } from "@/lib/env";
import { verifyPassword } from "@/lib/password";
import { createSessionValue, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/session";

const MAX_ATTEMPTS = 5;
const WINDOW_MINUTES = 15;

function windowStart(now: Date): string {
  const start = new Date(now);
  start.setUTCMinutes(Math.floor(start.getUTCMinutes() / WINDOW_MINUTES) * WINDOW_MINUTES, 0, 0);
  return start.toISOString();
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await handle(request);
  } catch (error) {
    // A 500 with an empty body is unreadable from the outside; say what broke, without
    // echoing any value. The log line is what the operator sees in `wrangler tail`.
    console.error("login failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json(
      { error: "login_failed", message: error instanceof Error ? error.message.slice(0, 200) : "unknown" },
      { status: 500 },
    );
  }
}

async function handle(request: Request): Promise<Response> {
  const form = await request.formData().catch(() => null);
  const password = typeof form?.get("password") === "string" ? String(form.get("password")) : "";
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

  const database = await db();
  const start = windowStart(new Date());
  const attempts = await database
    .prepare("SELECT count FROM login_attempts WHERE ip = ?1 AND window_start = ?2")
    .bind(ip, start)
    .first<{ count: number }>();
  if ((attempts?.count ?? 0) >= MAX_ATTEMPTS) {
    return NextResponse.redirect(new URL("/login?error=too_many", request.url), { status: 303 });
  }

  if (!(await verifyPassword(password, await setting("OPERATOR_PASSWORD_HASH")))) {
    await database
      .prepare(
        `INSERT INTO login_attempts (ip, window_start, count) VALUES (?1, ?2, 1)
         ON CONFLICT (ip, window_start) DO UPDATE SET count = count + 1`,
      )
      .bind(ip, start)
      .run();
    return NextResponse.redirect(new URL("/login?error=1", request.url), { status: 303 });
  }

  await database.prepare("DELETE FROM login_attempts WHERE ip = ?1").bind(ip).run();

  const secret = await setting("SESSION_SECRET");
  if (!secret) return NextResponse.json({ error: "SESSION_SECRET is not configured" }, { status: 500 });
  const value = await createSessionValue({ sub: "operator", role: "operator" }, secret);

  const response = NextResponse.redirect(new URL("/c/all/overview", request.url), { status: 303 });
  response.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  return response;
}
