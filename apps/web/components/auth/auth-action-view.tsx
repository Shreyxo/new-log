"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { checkActionCode } from "firebase/auth";
import { auth, mapFirebaseAuthError } from "@/lib/firebase";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { VerifyEmailView } from "@/components/auth/verify-email-view";

type ActionMode = "verifyEmail" | "resetPassword" | string | undefined;

export function AuthActionView({ mode, oobCode }: { mode?: ActionMode; oobCode?: string }) {
  const [validatedMode, setValidatedMode] = useState<"verifyEmail" | "resetPassword" | "error" | "loading">(
    oobCode ? "loading" : "error",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    oobCode ? null : "This action link is missing its verification or reset code.",
  );

  useEffect(() => {
    let cancelled = false;
    if (!oobCode) return;

    async function validate() {
      try {
        const info = await checkActionCode(auth, oobCode!);
        if (cancelled) return;

        if (info.operation === "PASSWORD_RESET" || mode === "resetPassword") {
          if (info.operation !== "PASSWORD_RESET") {
            setValidatedMode("error");
            setErrorMessage("This link is not a valid password reset link.");
            return;
          }
          setValidatedMode("resetPassword");
          return;
        }

        if (info.operation === "VERIFY_EMAIL" || mode === "verifyEmail") {
          if (info.operation !== "VERIFY_EMAIL") {
            setValidatedMode("error");
            setErrorMessage("This link is not a valid email verification link.");
            return;
          }
          setValidatedMode("verifyEmail");
          return;
        }

        setValidatedMode("error");
        setErrorMessage("Unsupported authentication action link.");
      } catch (err) {
        if (cancelled) return;
        setValidatedMode("error");
        setErrorMessage(mapFirebaseAuthError(err, "This action link is invalid or has expired."));
      }
    }

    void validate();
    return () => {
      cancelled = true;
    };
  }, [oobCode, mode]);

  if (validatedMode === "loading") {
    return (
      <Alert>
        <AlertDescription>Validating your link…</AlertDescription>
      </Alert>
    );
  }

  if (validatedMode === "resetPassword" && oobCode) {
    return <ResetPasswordForm oobCode={oobCode} />;
  }

  if (validatedMode === "verifyEmail" && oobCode) {
    return (
      <VerifyEmailView
        verifiedEmail={null}
        errorMessage={null}
        oobCode={oobCode}
        mode="verifyEmail"
      />
    );
  }

  return (
    <div className="space-y-4">
      <Alert variant="destructive">
        <AlertDescription>{errorMessage || "Invalid or expired action link."}</AlertDescription>
      </Alert>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button asChild variant="outline" className="w-full">
          <Link href="/verify-email">Resend verification</Link>
        </Button>
        <Button asChild variant="outline" className="w-full">
          <Link href="/forgot-password">Reset password</Link>
        </Button>
      </div>
      <Button asChild className="w-full">
        <Link href="/login">Back to sign in</Link>
      </Button>
    </div>
  );
}
