import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAuthPolicy } from "@/lib/auth-policy";
import { VerifyEmailView } from "@/components/auth/verify-email-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verify email — Digital BE Log Book" };

export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams?: { email?: string };
}) {
  const policy = getAuthPolicy();
  const initialEmail = typeof searchParams?.email === "string" ? searchParams.email : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Email verification</CardTitle>
        <CardDescription>
          Enter your email, password, and 6-digit OTP to activate your account.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <VerifyEmailView
          initialEmail={initialEmail}
          temporaryBypassActive={policy.temporaryEmailVerificationBypass}
        />
      </CardContent>
    </Card>
  );
}
