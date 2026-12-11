"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { resetPasswordAction } from "@/lib/actions/auth";
import { otpSchema, passwordSchema } from "@/lib/validation/auth";

const formSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email address"),
    otp: otpSchema,
    password: passwordSchema,
    confirm: z.string().min(1, "Please confirm your password"),
  })
  .refine((data) => data.password === data.confirm, {
    message: "The two passwords do not match",
    path: ["confirm"],
  });

type Values = z.infer<typeof formSchema>;

export function ResetPasswordForm({
  initialEmail = "",
  onResend,
  resendCooldown = 0,
  isResending = false,
  resendStatus = null,
}: {
  initialEmail?: string;
  onResend?: (email: string) => void;
  resendCooldown?: number;
  isResending?: boolean;
  resendStatus?: string | null;
}) {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: initialEmail, otp: "", password: "", confirm: "" },
  });

  useEffect(() => {
    if (initialEmail) {
      setValue("email", initialEmail);
    }
  }, [initialEmail, setValue]);

  async function onSubmit(values: Values) {
    setFormError(null);
    const result = await resetPasswordAction({
      email: values.email,
      otp: values.otp,
      password: values.password,
    });
    if (!result.success) {
      setFormError(result.error);
      return;
    }
    setDoneMessage(result.data?.message || "Password updated successfully. Redirecting you to sign in…");
    setTimeout(() => router.push("/login"), 2000);
  }

  if (doneMessage) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>{doneMessage}</AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link href="/login">Go to sign in</Link>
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

      {resendStatus ? (
        <Alert>
          <AlertDescription>{resendStatus}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="reset-email">College email</Label>
        <Input
          id="reset-email"
          type="email"
          autoComplete="email"
          placeholder="e.g. student@apcoer.edu.in"
          {...register("email")}
        />
        {errors.email ? <p className="text-xs text-destructive">{errors.email.message}</p> : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor="reset-otp">6-digit reset code</Label>
        <Input
          id="reset-otp"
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

      <div className="space-y-1">
        <Label htmlFor="password">New password</Label>
        <PasswordInput
          id="password"
          autoComplete="new-password"
          placeholder="Enter new password"
          {...register("password")}
        />
        {errors.password ? (
          <p className="text-xs text-destructive">{errors.password.message}</p>
        ) : (
          <p className="text-xs text-muted-foreground">Minimum 8 characters.</p>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor="confirm">Confirm new password</Label>
        <PasswordInput
          id="confirm"
          autoComplete="new-password"
          placeholder="Confirm new password"
          {...register("confirm")}
        />
        {errors.confirm ? (
          <p className="text-xs text-destructive">{errors.confirm.message}</p>
        ) : null}
      </div>

      <Button type="submit" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Resetting password…" : "Reset password"}
      </Button>

      {onResend ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onResend(getValues("email"))}
          disabled={isResending || resendCooldown > 0}
          className="w-full text-xs"
        >
          {isResending
            ? "Sending…"
            : resendCooldown > 0
              ? `Resend code available in ${resendCooldown}s`
              : "Resend code"}
        </Button>
      ) : null}

      <div className="text-center pt-2">
        <Link href="/login" className="text-xs text-muted-foreground hover:underline">
          Back to sign in
        </Link>
      </div>
    </form>
  );
}
