import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { getAuthPolicy } from "@/lib/auth-policy";

export const dynamic = "force-dynamic";
export const metadata = { title: "Forgot password — Digital BE Log Book" };

export default function ForgotPasswordPage() {
  const { emailRecoveryEnabled } = getAuthPolicy();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Forgot password</CardTitle>
        <CardDescription>
          {emailRecoveryEnabled
            ? "Enter your email to receive a 6-digit password reset code."
            : "Password recovery requires administrator assistance right now."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ForgotPasswordForm emailRecoveryEnabled={emailRecoveryEnabled} />
        <p className="text-center text-xs">
          <Link className="underline" href="/login">
            Back to sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
