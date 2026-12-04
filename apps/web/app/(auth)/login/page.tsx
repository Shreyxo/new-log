import { Suspense } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoginForm } from "@/components/auth/login-form";
import { getAuthPolicy } from "@/lib/auth-policy";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — Digital BE Log Book" };

export default function LoginPage() {
  const policy = getAuthPolicy();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
        <CardDescription>Students, guides and the HOD use this page.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Suspense fallback={null}>
          <LoginForm
            verificationRequired={policy.studentVerificationRequired}
            temporaryBypassActive={policy.temporaryEmailVerificationBypass}
          />
        </Suspense>
        <div className="flex justify-between text-xs">
          <Link className="underline" href="/signup">
            Create a student account
          </Link>
          <Link className="underline" href="/forgot-password">
            Forgot password?
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
