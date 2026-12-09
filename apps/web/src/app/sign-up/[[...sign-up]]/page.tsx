import { SignUp } from "@clerk/nextjs";
import { Suspense } from "react";
import "@/components/setup-workspace.css";

export default function SignUpPage() {
  return (
    <div className="auth-page setup-workspace">
      <p className="auth-lead">Create an account to set up your business and website.</p>
      <Suspense>
        <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/start" />
      </Suspense>
    </div>
  );
}
