import type { Metadata } from "next";
import "@/components/setup-workspace.css";

export const metadata: Metadata = { title: "Sign in — weareheadless" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="login setup-login">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/favicon.svg" alt="" width="52" height="52" />
      <h1>Operator sign in</h1>
      <form action="/api/login" method="post">
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" autoFocus required />
        <button type="submit" className="btn btn-wide">
          Sign in
        </button>
      </form>
      {error === "too_many" ? <p className="error">Too many tries. Wait a few minutes, then try again.</p> : null}
      {error === "1" ? <p className="error">That password didn&apos;t work. Check it and try again.</p> : null}
    </div>
  );
}
