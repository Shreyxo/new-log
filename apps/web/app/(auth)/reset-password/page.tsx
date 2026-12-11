import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reset password — Digital BE Log Book" };

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams?: { email?: string };
}) {
  const initialEmail = typeof searchParams?.email === "string" ? searchParams.email : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Reset password</CardTitle>
        <CardDescription>
          Enter your email, 6-digit reset code, and a new password.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ResetPasswordForm initialEmail={initialEmail} />
        <p className="text-center text-xs">
          Need a code?{" "}
          <Link className="underline" href="/forgot-password">
            Request reset code
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
