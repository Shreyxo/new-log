"use client";

import { useState } from "react";
import { signIn, getSession } from "next-auth/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { VerifyEmailView } from "@/components/auth/verify-email-view";
import { signUpAction } from "@/lib/actions/auth";
import { signupSchema } from "@/lib/validation/auth";
import { homeForRole } from "@/lib/roles";

type SignupValues = z.infer<typeof signupSchema>;

export function SignupForm({
  verificationRequired,
  temporaryBypassActive = false,
}: {
  verificationRequired: boolean;
  temporaryBypassActive?: boolean;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingVerification, setPendingVerification] = useState<{
    email: string;
    password: string;
    message: string;
  } | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: "", email: "", rollNo: "", mobile: "", password: "" },
  });

  async function onSubmit(values: SignupValues) {
    setFormError(null);

    const result = await signUpAction(values);
    if (!result.success) {
      setFormError(result.error);
      return;
    }

    if (temporaryBypassActive || !verificationRequired || !result.data.verificationRequired) {
      const signInResult = await signIn("credentials", {
        email: values.email,
        password: values.password,
        redirect: false,
      });

      if (signInResult && !signInResult.error) {
        const session = await getSession();
        const roleDestination = session?.user?.role ? homeForRole(session.user.role) : "/student";
        window.location.href = roleDestination === "/login" ? "/student" : roleDestination;
        return;
      }

      window.location.href = "/login?registered=1";
      return;
    }

    setPendingVerification({
      email: result.data.email || values.email,
      password: values.password,
      message: result.data.message,
    });
  }

  if (pendingVerification) {
    return (
      <VerifyEmailView
        initialEmail={pendingVerification.email}
        initialPassword={pendingVerification.password}
        initialMessage={pendingVerification.message}
        temporaryBypassActive={temporaryBypassActive}
      />
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {temporaryBypassActive ? (
        <Alert>
          <AlertDescription>
            Temporary notice: Email verification is currently disabled. After creating your account, you will be signed in immediately.
          </AlertDescription>
        </Alert>
      ) : null}

      {formError ? (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="name">Full name</Label>
        <Input id="name" {...register("name")} />
        {errors.name ? <p className="text-xs text-destructive">{errors.name.message}</p> : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor="email">College email</Label>
        <Input id="email" type="email" autoComplete="email" {...register("email")} />
        {errors.email ? <p className="text-xs text-destructive">{errors.email.message}</p> : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="rollNo">Roll number</Label>
          <Input id="rollNo" {...register("rollNo")} />
          {errors.rollNo ? <p className="text-xs text-destructive">{errors.rollNo.message}</p> : null}
        </div>

        <div className="space-y-1">
          <Label htmlFor="mobile">Mobile number</Label>
          <Input id="mobile" inputMode="numeric" {...register("mobile")} />
          {errors.mobile ? <p className="text-xs text-destructive">{errors.mobile.message}</p> : null}
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="password">Password</Label>
        <PasswordInput
          id="password"
          autoComplete="new-password"
          {...register("password")}
        />
        {errors.password ? (
          <p className="text-xs text-destructive">{errors.password.message}</p>
        ) : null}
        <p className="text-xs text-muted-foreground">At least 8 characters.</p>
      </div>

      <Button type="submit" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Creating account…" : "Create student account"}
      </Button>

      <p className="text-center text-xs text-muted-foreground">
        Staff accounts (guide / HOD) are created by the Head of Department, not here.
      </p>
    </form>
  );
}
