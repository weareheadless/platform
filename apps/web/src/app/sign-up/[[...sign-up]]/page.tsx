import { SignUp } from "@clerk/nextjs";
import { Suspense } from "react";

export default function SignUpPage() {
  return (
    <div className="auth-page">
      <p className="auth-lead">Describe your business, get your website in two minutes. Free to build and preview.</p>
      <Suspense>
        <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/start" />
      </Suspense>
    </div>
  );
}
