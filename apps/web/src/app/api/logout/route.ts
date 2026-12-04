import { NextResponse } from "next/server";

import { SESSION_COOKIE } from "@/lib/session";

export async function POST(request: Request): Promise<Response> {
  const response = NextResponse.redirect(new URL("/login", request.url), { status: 303 });
  response.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
