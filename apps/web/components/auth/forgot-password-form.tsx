"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { sendPasswordResetEmail } from "firebase/auth";
import { auth, getActionCodeSettings, mapFirebaseAuthError } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { requestPasswordResetAction } from "@/lib/actions/auth";
import { forgotPasswordSchema } from "@/lib/validation/auth";

type Values = z.infer<typeof forgotPasswordSchema>;

export function ForgotPasswordForm() {
  const [sent, setSent] = useState<{ resetUrl?: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });

  async function onSubmit(values: Values) {
    setFormError(null);

    // 1. Try Firebase password reset email first
    let firebaseSent = false;
    try {
      await sendPasswordResetEmail(auth, values.email, getActionCodeSettings("/reset-password"));
      firebaseSent = true;
    } catch (fbErr: unknown) {
      const code =
        typeof fbErr === "object" && fbErr !== null && "code" in fbErr
          ? String((fbErr as { code?: unknown }).code ?? "")
          : "";
      if (
        code === "auth/too-many-requests" ||
        code === "auth/network-request-failed" ||
        code === "auth/invalid-email"
      ) {
        setFormError(mapFirebaseAuthError(fbErr));
        return;
      }
      console.info("[AUTH] Firebase sendPasswordResetEmail status:", code || (fbErr as Error)?.message);
    }

    // 2. If user is not yet in Firebase (legacy unmigrated user), fallback to backend token reset
    if (!firebaseSent) {
      try {
        const result = await requestPasswordResetAction(values);
        if (result.success && result.data.resetUrl) {
          setSent(result.data);
          return;
        }
      } catch (legacyErr) {
        console.warn("[AUTH] Legacy password reset fallback:", legacyErr);
      }
    }

    // Generic response to prevent email enumeration
    setSent({});
  }

  if (sent) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            If an account exists with this email address, a password reset link has been sent.
          </AlertDescription>
        </Alert>
        {sent.resetUrl ? (
          <Alert>
            <AlertDescription>
              <span className="font-medium">Development mode:</span>{" "}
              <Link className="underline" href={sent.resetUrl}>
                Reset my password
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}
        <Button asChild variant="outline" className="w-full">
          <Link href="/login">Back to sign in</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {formError ? (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="email">College email</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="e.g. student@apcoer.edu.in"
          {...register("email")}
        />
        {errors.email ? <p className="text-xs text-destructive">{errors.email.message}</p> : null}
      </div>

      <Button type="submit" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Sending reset link…" : "Send password reset link"}
      </Button>
    </form>
  );
}
