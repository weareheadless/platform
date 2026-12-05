import { SignIn } from "@clerk/nextjs";
import { Suspense } from "react";

export default function SignInPage() {
  return (
    <div className="auth-page">
      <Suspense>
        <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/start" />
      </Suspense>
    </div>
  );
}
