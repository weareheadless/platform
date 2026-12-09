import { SignIn } from "@clerk/nextjs";
import { Suspense } from "react";
import "@/components/setup-workspace.css";

export default function SignInPage() {
  return (
    <div className="auth-page setup-workspace">
      <Suspense>
        <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/start" />
      </Suspense>
    </div>
  );
}
