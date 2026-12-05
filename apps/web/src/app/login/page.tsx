import type { Metadata } from "next";

export const metadata: Metadata = { title: "Sign in — weareheadless" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="login">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/favicon.svg" alt="" width="52" height="52" />
      <h1>
        Welcome <span className="grad">back</span>.
      </h1>
      <p className="lede">Sign in to see what we've published for you and what needs you today.</p>
      <form action="/api/login" method="post">
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" autoFocus required />
        <button type="submit" className="btn btn-wide">
          Sign in
        </button>
      </form>
      {error === "too_many" ? <p className="error">Too many tries. Wait a few minutes, then try again.</p> : null}
      {error === "1" ? <p className="error">That password didn't work. Check it and try again.</p> : null}
    </div>
  );
}
