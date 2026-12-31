"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { requestPasswordResetAction } from "@/lib/actions/auth";
import { forgotPasswordSchema } from "@/lib/validation/auth";

type Values = z.infer<typeof forgotPasswordSchema>;

export function ForgotPasswordForm({
  emailRecoveryEnabled = true,
}: {
  emailRecoveryEnabled?: boolean;
}) {
  const [requestedEmail, setRequestedEmail] = useState<string | null>(null);
  const [genericMessage, setGenericMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [isResending, setIsResending] = useState(false);
  const [resendStatus, setResendStatus] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  if (!emailRecoveryEnabled) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            Password recovery via email is temporarily disabled because outbound email delivery is currently unavailable. Please contact your department administrator or HOD to recover your account.
          </AlertDescription>
        </Alert>
        <Button asChild variant="outline" className="w-full">
          <Link href="/login">Back to sign in</Link>
        </Button>
      </div>
    );
  }

  async function onSubmit(values: Values) {
    setFormError(null);
    const result = await requestPasswordResetAction(values);
    if (!result.success) {
      setFormError(result.error);
      return;
    }
    setRequestedEmail(values.email);
    setGenericMessage(result.data.message);
    setCooldown(60);
  }

  async function handleResend(email: string) {
    const trimmed = email.trim();
    if (!trimmed) return;

    setIsResending(true);
    setResendStatus(null);
    const result = await requestPasswordResetAction({ email: trimmed });
    setIsResending(false);

    if (!result.success) {
      setResendStatus(result.error);
      return;
    }
    setResendStatus(result.data.message);
    setCooldown(60);
  }

  if (requestedEmail) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            {genericMessage ||
              "If an account exists with this email address, a 6-digit password reset code has been sent. It expires in 10 minutes."}
          </AlertDescription>
        </Alert>
        <ResetPasswordForm
          initialEmail={requestedEmail}
          onResend={handleResend}
          resendCooldown={cooldown}
          isResending={isResending}
          resendStatus={resendStatus}
        />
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
        {isSubmitting ? "Sending reset code…" : "Send reset code"}
      </Button>
    </form>
  );
}
