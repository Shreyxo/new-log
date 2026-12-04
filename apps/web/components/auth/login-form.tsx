"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { signIn, signOut, getSession } from "next-auth/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import Link from "next/link";
import {
  signInWithEmailAndPassword,
  sendEmailVerification,
  reload,
  signOut as firebaseSignOut,
} from "firebase/auth";
import {
  auth,
  clearFirebaseSession,
  getActionCodeSettings,
  mapFirebaseAuthError,
  syncFirebaseSession,
} from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { loginSchema } from "@/lib/validation/auth";
import { resendVerificationAction, syncEmailVerificationAction } from "@/lib/actions/auth";
import { homeForRole } from "@/lib/roles";

type LoginValues = z.infer<typeof loginSchema>;

function safeNextPath(rawNext: string | null): string | null {
  if (!rawNext) return null;
  if (!rawNext.startsWith("/") || rawNext.startsWith("//")) return null;
  return rawNext;
}

export function LoginForm() {
  const searchParams = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);
  const [isUnverified, setIsUnverified] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState("");
  const [resendStatus, setResendStatus] = useState<string | null>(null);
  const [resendDevUrl, setResendDevUrl] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [isCheckingVerification, setIsCheckingVerification] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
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

  async function completeLoginWithToken(idToken: string) {
    const result = await signIn("credentials", {
      idToken,
      redirect: false,
    });

    if (!result || result.error) {
      if (result?.error === "EMAIL_NOT_VERIFIED") {
        setIsUnverified(true);
        setUnverifiedEmail(getValues("email"));
        setFormError("Please verify your email address before signing in.");
        return false;
      }
      if (result?.error === "ACCOUNT_INACTIVE") {
        setFormError("This account has been deactivated. Please contact your HOD.");
        return false;
      }
      if (result?.error === "RATE_LIMITED") {
        setFormError("Too many sign in attempts. Please wait a few minutes and try again.");
        return false;
      }
      setFormError("Could not sign you in. Check your email and password.");
      return false;
    }

    await syncFirebaseSession(idToken);
    const session = await getSession();
    const next = safeNextPath(searchParams.get("next"));
    const roleDestination = session?.user?.role ? homeForRole(session.user.role) : "/";
    const destination = next || (roleDestination === "/login" ? "/" : roleDestination);
    window.location.href = destination;
    return true;
  }

  async function handleVerifyAgain() {
    setIsCheckingVerification(true);
    setResendStatus(null);
    setFormError(null);

    try {
      if (!auth.currentUser) {
        setFormError("Please enter your email and password and click Sign in.");
        return;
      }
      await reload(auth.currentUser);
      if (!auth.currentUser.emailVerified) {
        setFormError("Your email is not verified yet. Please click the verification link in your inbox.");
        return;
      }

      const idToken = await auth.currentUser.getIdToken(true);
      await syncEmailVerificationAction(idToken);
      setIsUnverified(false);
      await completeLoginWithToken(idToken);
    } catch (err) {
      setFormError(mapFirebaseAuthError(err, "Could not verify email status. Please try signing in again."));
    } finally {
      setIsCheckingVerification(false);
    }
  }

  async function handleResendVerification() {
    const email = unverifiedEmail || getValues("email");
    if (!email) return;

    setIsResending(true);
    setResendStatus(null);
    setResendDevUrl(null);

    try {
      if (auth.currentUser && auth.currentUser.email?.toLowerCase() === email.toLowerCase()) {
        await sendEmailVerification(auth.currentUser, getActionCodeSettings("/verify-email"));
        setResendStatus("Verification email sent! Check your inbox.");
        startCooldown(60);
        setIsResending(false);
        return;
      }
    } catch (fbResendErr: unknown) {
      const code =
        typeof fbResendErr === "object" && fbResendErr !== null && "code" in fbResendErr
          ? String((fbResendErr as { code?: unknown }).code ?? "")
          : "";
      if (code === "auth/too-many-requests") {
        setResendStatus(mapFirebaseAuthError(fbResendErr));
        startCooldown(60);
        setIsResending(false);
        return;
      }
      console.warn("Client sendEmailVerification failed, falling back to server action:", fbResendErr);
    }

    const result = await resendVerificationAction({ email });
    setIsResending(false);

    if (result.success) {
      if (result.data.alreadyVerified) {
        setResendStatus("Your email is already verified. You can sign in.");
        setIsUnverified(false);
      } else {
        setResendStatus("Verification email sent! Check your inbox.");
        if (result.data.verificationUrl) {
          setResendDevUrl(result.data.verificationUrl);
        }
        startCooldown(60);
      }
    } else {
      setResendStatus(result.error);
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
      setIsUnverified(false);
      setUnverifiedEmail("");
      setFormError(null);
      setResendStatus(null);
    } finally {
      setIsSigningOut(false);
    }
  }

  async function onSubmit(values: LoginValues) {
    setFormError(null);
    setIsUnverified(false);
    setResendStatus(null);
    setResendDevUrl(null);

    // Step 1: Attempt Firebase Authentication client sign-in
    let idToken: string | null = null;
    try {
      const userCredential = await signInWithEmailAndPassword(auth, values.email, values.password);
      await reload(userCredential.user);
      idToken = await userCredential.user.getIdToken(true);
    } catch (firebaseErr: unknown) {
      const code =
        typeof firebaseErr === "object" && firebaseErr !== null && "code" in firebaseErr
          ? String((firebaseErr as { code?: unknown }).code ?? "")
          : "";

      // Surface operational/config/rate-limit errors directly instead of masking them
      if (
        code === "auth/too-many-requests" ||
        code === "auth/network-request-failed" ||
        code === "auth/api-key-not-valid" ||
        code === "auth/unauthorized-domain" ||
        code === "auth/user-disabled"
      ) {
        setFormError(mapFirebaseAuthError(firebaseErr));
        return;
      }

      // If user does not exist in Firebase yet (legacy user awaiting migration),
      // proceed to attempt migration via NextAuth Credentials Provider.
      console.info("[AUTH] Firebase client sign-in deferred/failed:", code || (firebaseErr as Error)?.message);
    }

    // Step 2: NextAuth credentials sign-in
    // If idToken is present, backend verifies the Firebase token & links/checks PostgreSQL user.
    // If idToken is null, backend checks legacy password and migrates user to Firebase.
    const result = await signIn("credentials", {
      ...(idToken ? { idToken } : { email: values.email, password: values.password }),
      redirect: false,
    });

    if (!result || result.error) {
      if (result?.error === "EMAIL_NOT_VERIFIED") {
        setIsUnverified(true);
        setUnverifiedEmail(values.email);
        setFormError("Please verify your email address before signing in.");
        return;
      }
      if (result?.error === "ACCOUNT_INACTIVE") {
        setFormError("This account has been deactivated. Please contact your HOD.");
        return;
      }
      if (result?.error === "RATE_LIMITED") {
        setFormError("Too many sign in attempts. Please wait a few minutes and try again.");
        return;
      }
      if (result?.error === "MIGRATED_TO_FIREBASE") {
        setFormError("Could not sign you in. Check your email and password.");
        return;
      }
      setFormError("Could not sign you in. Check your email and password.");
      return;
    }

    // Step 3: Synchronize Firebase Client Session and __session cookie
    if (!idToken) {
      try {
        const syncedCred = await signInWithEmailAndPassword(auth, values.email, values.password);
        const newToken = await syncedCred.user.getIdToken();
        await syncFirebaseSession(newToken);
      } catch (fbSyncErr: unknown) {
        console.warn("[AUTH] Firebase client sync skipped or user only in DB:", (fbSyncErr as Error)?.message);
      }
    } else {
      await syncFirebaseSession(idToken);
    }

    const session = await getSession();
    const next = safeNextPath(searchParams.get("next"));
    const roleDestination = session?.user?.role ? homeForRole(session.user.role) : "/";
    const destination = next || (roleDestination === "/login" ? "/" : roleDestination);

    window.location.href = destination;
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {formError ? (
        <Alert variant={isUnverified ? "default" : "destructive"}>
          <AlertDescription>
            <div className="space-y-2">
              <p>{formError}</p>
              {isUnverified ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleVerifyAgain}
                    disabled={isCheckingVerification}
                    className="text-xs"
                  >
                    {isCheckingVerification ? "Checking…" : "Verify again"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResendVerification}
                    disabled={isResending || cooldown > 0}
                    className="text-xs"
                  >
                    {isResending
                      ? "Sending…"
                      : cooldown > 0
                        ? `Resend available in ${cooldown}s`
                        : "Resend verification email"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleSignOut}
                    disabled={isSigningOut}
                    className="text-xs"
                  >
                    {isSigningOut ? "Signing out…" : "Log out"}
                  </Button>
                </div>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {resendStatus ? (
        <Alert>
          <AlertDescription>{resendStatus}</AlertDescription>
        </Alert>
      ) : null}

      {resendDevUrl ? (
        <Alert>
          <AlertDescription>
            <span className="font-medium">Dev link:</span>{" "}
            <Link className="underline" href={resendDevUrl}>
              Click to verify email
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="email">College email</Label>
        <Input id="email" type="email" autoComplete="email" {...register("email")} />
        {errors.email ? <p className="text-xs text-destructive">{errors.email.message}</p> : null}
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          <Link
            href="/forgot-password"
            className="text-xs text-muted-foreground hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        <PasswordInput
          id="password"
          autoComplete="current-password"
          {...register("password")}
        />
        {errors.password ? (
          <p className="text-xs text-destructive">{errors.password.message}</p>
        ) : null}
      </div>

      <Button type="submit" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
