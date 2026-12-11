"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { resendVerificationAction, verifyEmailOtpAction } from "@/lib/actions/auth";
import { verifyEmailOtpSchema } from "@/lib/validation/auth";

type VerifyValues = z.infer<typeof verifyEmailOtpSchema>;

type Props = {
  initialEmail?: string;
  initialPassword?: string;
  initialMessage?: string;
  temporaryBypassActive?: boolean;
};

export function VerifyEmailView({
  initialEmail = "",
  initialPassword = "",
  initialMessage,
  temporaryBypassActive = false,
}: Props) {
  const [formError, setFormError] = useState<string | null>(null);
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [alreadyVerified, setAlreadyVerified] = useState(false);
  const [resendStatus, setResendStatus] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<VerifyValues>({
    resolver: zodResolver(verifyEmailOtpSchema),
    defaultValues: {
      email: initialEmail,
      password: initialPassword,
      otp: "",
    },
  });

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  if (temporaryBypassActive) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            Temporary notice: Email verification is currently disabled. You can sign in directly without verifying your email address.
          </AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </div>
    );
  }

  async function handleResend() {
    const targetEmail = getValues("email").trim();
    if (!targetEmail) {
      setResendStatus("Enter your email address first to resend the code.");
      return;
    }

    setIsResending(true);
    setResendStatus(null);
    setFormError(null);

    const result = await resendVerificationAction({ email: targetEmail });
    setIsResending(false);

    if (result.success) {
      if (result.data.alreadyVerified) {
        setResendStatus("This email is already verified. You can sign in right away.");
      } else {
        setResendStatus(result.data.message);
        setCooldown(60);
      }
    } else {
      setResendStatus(result.error);
    }
  }

  async function onSubmit(values: VerifyValues) {
    setFormError(null);
    setResendStatus(null);

    const result = await verifyEmailOtpAction(values);
    if (!result.success) {
      setFormError(result.error);
      return;
    }

    setVerifiedEmail(result.data.email);
    setAlreadyVerified(Boolean(result.data.alreadyVerified));
  }

  if (verifiedEmail) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            {alreadyVerified ? (
              <span>
                Your email <span className="font-semibold">{verifiedEmail}</span> is already verified. You can sign in.
              </span>
            ) : (
              <span>
                Your email <span className="font-semibold">{verifiedEmail}</span> has been verified! You can now sign in to access your Project Logbook.
              </span>
            )}
          </AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Alert>
        <AlertDescription>
          {initialMessage ||
            "Enter your registered email, password, and the 6-digit verification code sent to your email. The code expires in 10 minutes."}
        </AlertDescription>
      </Alert>

      {formError ? (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      {resendStatus ? (
        <Alert>
          <AlertDescription>{resendStatus}</AlertDescription>
        </Alert>
      ) : null}

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="space-y-1">
          <Label htmlFor="verify-email">College email</Label>
          <Input
            id="verify-email"
            type="email"
            autoComplete="email"
            placeholder="e.g. student@apcoer.edu.in"
            {...register("email")}
          />
          {errors.email ? <p className="text-xs text-destructive">{errors.email.message}</p> : null}
        </div>

        <div className="space-y-1">
          <Label htmlFor="verify-password">Password</Label>
          <PasswordInput
            id="verify-password"
            autoComplete="current-password"
            placeholder="Enter your account password"
            {...register("password")}
          />
          {errors.password ? <p className="text-xs text-destructive">{errors.password.message}</p> : null}
        </div>

        <div className="space-y-1">
          <Label htmlFor="verify-otp">6-digit verification code</Label>
          <Input
            id="verify-otp"
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
            placeholder="123456"
            className="font-mono tracking-widest"
            {...register("otp")}
          />
          {errors.otp ? <p className="text-xs text-destructive">{errors.otp.message}</p> : null}
        </div>

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? "Verifying…" : "Verify email"}
        </Button>
      </form>

      <div className="flex flex-col gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleResend}
          disabled={isResending || cooldown > 0}
          className="w-full text-xs"
        >
          {isResending
            ? "Sending…"
            : cooldown > 0
              ? `Resend code available in ${cooldown}s`
              : "Resend code"}
        </Button>

        <Button asChild variant="ghost" size="sm" className="w-full text-xs">
          <Link href="/login">Back to sign in</Link>
        </Button>
      </div>
    </div>
  );
}
