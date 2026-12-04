import type { Metadata } from "next";

export const metadata: Metadata = { title: "Sign in — weareheadless platform" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="login">
      <h1>weareheadless platform</h1>
      <form action="/api/login" method="post">
        <label htmlFor="password">Operator password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" autoFocus required />
        <button type="submit">Sign in</button>
      </form>
      {error === "too_many" ? <p className="error">Too many attempts. Try again in a few minutes.</p> : null}
      {error === "1" ? <p className="error">That password is not right.</p> : null}
    </main>
  );
}
