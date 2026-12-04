"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { signIn, signOut, getSession } from "next-auth/react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  deleteUser,
  reload,
  signOut as firebaseSignOut,
} from "firebase/auth";
import {
  auth,
  clearFirebaseSession,
  mapFirebaseAuthError,
  resendClientVerificationEmail,
  syncFirebaseSession,
} from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  signUpFirebaseAction,
  resendVerificationAction,
  syncEmailVerificationAction,
} from "@/lib/actions/auth";
import { signupSchema } from "@/lib/validation/auth";
import { homeForRole } from "@/lib/roles";

type SignupValues = z.infer<typeof signupSchema>;

export function SignupForm({ verificationRequired }: { verificationRequired: boolean }) {
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<{ verificationUrl?: string; message?: string } | null>(null);
  const [registeredEmail, setRegisteredEmail] = useState<string>("");
  const [isResending, setIsResending] = useState(false);
  const [isCheckingVerification, setIsCheckingVerification] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [resendStatus, setResendStatus] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendDevUrl, setResendDevUrl] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: "", email: "", rollNo: "", mobile: "", password: "" },
  });

  function startCooldown(seconds = 60) {
    setCooldown(seconds);
    const timer = setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }

  async function handleResendVerification() {
    if (!registeredEmail) return;
    setIsResending(true);
    setResendStatus(null);
    setResendError(null);
    setResendDevUrl(null);

    const clientResult = await resendClientVerificationEmail(
      auth.currentUser,
      "signup_resend",
      registeredEmail,
    );
    if (clientResult.status === "sent") {
      setResendStatus("A new verification email has been sent. Please check your inbox.");
      startCooldown(60);
      setIsResending(false);
      return;
    }
    if (clientResult.status === "already_verified") {
      setResendStatus("Your email is already verified. Click 'I have verified my email' below to continue.");
      setIsResending(false);
      return;
    }
    if (clientResult.status === "error") {
      setResendError(clientResult.message);
      if (clientResult.isRateLimited) {
        startCooldown(60);
      }
      setIsResending(false);
      return;
    }

    const result = await resendVerificationAction({ email: registeredEmail });
    setIsResending(false);

    if (result.success) {
      if (result.data.alreadyVerified) {
        setResendStatus("Your email is already verified. Click 'I have verified my email' below to continue.");
      } else {
        setResendStatus("A new verification email has been sent. Please check your inbox.");
        if (result.data.verificationUrl) {
          setResendDevUrl(result.data.verificationUrl);
        }
        startCooldown(60);
      }
    } else {
      setResendError(result.error);
    }
  }

  async function handleVerifyAgain() {
    setIsCheckingVerification(true);
    setResendError(null);
    setResendStatus(null);

    try {
      if (!auth.currentUser) {
        setResendError("Please sign in on the login page after verifying your email.");
        return;
      }

      await reload(auth.currentUser);
      if (!auth.currentUser.emailVerified) {
        setResendError("Your email is not verified yet. Please click the verification link in your inbox first.");
        return;
      }

      const idToken = await auth.currentUser.getIdToken(true);
      const syncRes = await syncEmailVerificationAction(idToken);
      if (!syncRes.success) {
        setResendError(syncRes.error);
        return;
      }

      const loginRes = await signIn("credentials", { idToken, redirect: false });
      if (loginRes?.error) {
        setResendError("Email verified! Please sign in on the login page to continue.");
        return;
      }

      await syncFirebaseSession(idToken);
      const session = await getSession();
      const destination = session?.user?.role ? homeForRole(session.user.role) : "/student";
      window.location.href = destination === "/login" ? "/student" : destination;
    } catch (err) {
      setResendError(mapFirebaseAuthError(err, "Could not verify status. Please try signing in."));
    } finally {
      setIsCheckingVerification(false);
    }
  }

  async function handleSignOut() {
    setIsSigningOut(true);
    try {
      await Promise.allSettled([
        firebaseSignOut(auth).catch(() => undefined),
        clearFirebaseSession().catch(() => undefined),
        signOut({ redirect: false }).catch(() => undefined),
      ]);
    } finally {
      window.location.href = "/login";
    }
  }

  async function onSubmit(values: SignupValues) {
    setFormError(null);
    setResendStatus(null);
    setResendError(null);

    // 1. Create account using Firebase client SDK (or safely recover orphaned Firebase account)
    let userCredential;
    let isRecoveredAccount = false;
    try {
      userCredential = await createUserWithEmailAndPassword(auth, values.email, values.password);
    } catch (fbError: unknown) {
      const code =
        typeof fbError === "object" && fbError !== null && "code" in fbError
          ? String((fbError as { code?: unknown }).code ?? "")
          : "";
      if (code === "auth/email-already-in-use") {
        // Orphaned account recovery: if Firebase user exists from a failed prior signup attempt,
        // require matching credentials before continuing PostgreSQL registration.
        try {
          userCredential = await signInWithEmailAndPassword(auth, values.email, values.password);
          isRecoveredAccount = true;
        } catch {
          setFormError("An account with this email already exists. Please sign in or use a different email.");
          return;
        }
      } else {
        setFormError(mapFirebaseAuthError(fbError, "Failed to create account. Please try again."));
        return;
      }
    }

    // 2. Send Firebase email verification when required and not yet verified
    let initialVerificationWarning: string | null = null;
    if (verificationRequired && (!isRecoveredAccount || !userCredential.user.emailVerified)) {
      const initialResult = await resendClientVerificationEmail(
        userCredential.user,
        "signup_initial",
        values.email,
      );
      if (initialResult.status === "error") {
        // Do not abort DB registration, but surface why verification delivery failed.
        initialVerificationWarning = initialResult.message;
      }
    }

    // 3. Send Firebase ID token and profile data to backend to create/link PostgreSQL student row
    let idToken: string;
    try {
      idToken = await userCredential.user.getIdToken();
    } catch {
      setFormError("Failed to authenticate account. Please try signing in.");
      return;
    }

    const result = await signUpFirebaseAction({
      idToken,
      name: values.name,
      rollNo: values.rollNo,
      mobile: values.mobile,
    });

    if (!result.success) {
      // Safe cleanup on backend failure (e.g. duplicate roll number or invalid domain).
      // Only delete newly created accounts, never pre-existing recovered accounts.
      if (!isRecoveredAccount) {
        try {
          await deleteUser(userCredential.user);
        } catch (delErr) {
          console.warn("[AUTH] Failed to cleanup Firebase user on client:", delErr);
        }
      }
      setFormError(result.error);
      return;
    }

    setRegisteredEmail(values.email);
    setDone(result.data);
    if (initialVerificationWarning) {
      setResendError(initialVerificationWarning);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>
            {verificationRequired ? (
              <span>
                Your account for <span className="font-semibold">{registeredEmail}</span> has been created. Please check
                your inbox and click the verification link before signing in.
              </span>
            ) : (
              "Your account has been created. You can sign in right away."
            )}
          </AlertDescription>
        </Alert>

        {verificationRequired ? (
          <div className="space-y-2">
            <Button
              type="button"
              onClick={handleVerifyAgain}
              disabled={isCheckingVerification}
              className="w-full"
            >
              {isCheckingVerification ? "Checking verification…" : "I have verified my email"}
            </Button>

            <p className="text-xs text-muted-foreground">
              Didn&apos;t receive the email? Check your spam folder or click below to resend.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResendVerification}
              disabled={isResending || cooldown > 0}
              className="w-full text-xs"
            >
              {isResending
                ? "Sending…"
                : cooldown > 0
                  ? `Resend available in ${cooldown}s`
                  : "Resend verification email"}
            </Button>
          </div>
        ) : null}

        {resendStatus ? (
          <Alert>
            <AlertDescription>{resendStatus}</AlertDescription>
          </Alert>
        ) : null}

        {resendError ? (
          <Alert variant="destructive">
            <AlertDescription>{resendError}</AlertDescription>
          </Alert>
        ) : null}

        {done.verificationUrl || resendDevUrl ? (
          <Alert>
            <AlertDescription>
              <span className="font-medium">Development link:</span>{" "}
              <Link className="underline" href={resendDevUrl || done.verificationUrl || "#"}>
                Verify my email
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button asChild variant="outline" className="w-full">
            <Link href="/login">Go to sign in</Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={handleSignOut}
            disabled={isSigningOut}
            className="w-full"
          >
            {isSigningOut ? "Signing out…" : "Log out"}
          </Button>
        </div>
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
