"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { signIn, signOut, getSession } from "next-auth/react";
import {
  applyActionCode,
  checkActionCode,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  signOut as firebaseSignOut,
  type User,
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import { resendVerificationAction, syncEmailVerificationAction } from "@/lib/actions/auth";
import { homeForRole } from "@/lib/roles";

type Props = {
  verifiedEmail: string | null;
  alreadyVerified?: boolean;
  errorMessage: string | null;
  errorCode?: string | null;
  oobCode?: string;
  mode?: string;
};

async function waitForAuthUser(): Promise<User | null> {
  if (typeof auth.authStateReady === "function") {
    await auth.authStateReady();
    return auth.currentUser;
  }
  return await new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });
}

export function VerifyEmailView({
  verifiedEmail: initialVerifiedEmail,
  alreadyVerified: initialAlreadyVerified,
  errorMessage: initialErrorMessage,
  errorCode: initialErrorCode,
  oobCode,
  mode,
}: Props) {
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(initialVerifiedEmail);
  const [alreadyVerified, setAlreadyVerified] = useState(Boolean(initialAlreadyVerified));
  const [errorMessage, setErrorMessage] = useState<string | null>(initialErrorMessage);
  const [errorCode, setErrorCode] = useState<string | null>(initialErrorCode ?? null);
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null);

  const [resendEmail, setResendEmail] = useState("");
  const [resendStatus, setResendStatus] = useState<string | null>(null);
  const [resendDevUrl, setResendDevUrl] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isApplyingCode, setIsApplyingCode] = useState(Boolean(oobCode));
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [checkStatus, setCheckStatus] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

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

  const establishVerifiedSessionAndRedirect = useCallback(async (user: User): Promise<boolean> => {
    const idToken = await user.getIdToken(true);
    const syncRes = await syncEmailVerificationAction(idToken);
    if (!syncRes.success) {
      setErrorMessage(syncRes.error);
      return false;
    }

    setVerifiedEmail(syncRes.data.email || user.email || "your email");
    setAlreadyVerified(Boolean(syncRes.data.alreadyVerified));
    setErrorMessage(null);

    const loginRes = await signIn("credentials", { idToken, redirect: false });
    if (loginRes && !loginRes.error) {
      await syncFirebaseSession(idToken);
      const session = await getSession();
      const destination = session?.user?.role ? homeForRole(session.user.role) : "/student";
      window.location.href = destination === "/login" ? "/student" : destination;
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      const user = await waitForAuthUser();
      if (cancelled) return;
      if (user?.email) {
        setCurrentUserEmail(user.email);
        setResendEmail((prev) => prev || user.email || "");
      }

      // 1. Handle Firebase oobCode verifyEmail action link directly if present
      if (oobCode && (mode === "verifyEmail" || !mode)) {
        setIsApplyingCode(true);
        try {
          const info = await checkActionCode(auth, oobCode);
          if (info.operation !== "VERIFY_EMAIL") {
            setErrorCode("INVALID_TOKEN");
            setErrorMessage("This action link is not an email verification link.");
            return;
          }
          await applyActionCode(auth, oobCode);
          const actionEmail = info.data.email || "";

          const refreshedUser = await waitForAuthUser();
          if (refreshedUser) {
            await reload(refreshedUser);
            if (refreshedUser.emailVerified) {
              const redirected = await establishVerifiedSessionAndRedirect(refreshedUser);
              if (redirected || cancelled) return;
            }
          }

          if (!cancelled) {
            setVerifiedEmail(actionEmail || refreshedUser?.email || "your email");
            setErrorMessage(null);
          }
        } catch (err: unknown) {
          if (cancelled) return;
          const code =
            typeof err === "object" && err !== null && "code" in err
              ? String((err as { code?: unknown }).code ?? "")
              : "";
          setErrorCode(code === "auth/expired-action-code" ? "EXPIRED_TOKEN" : "INVALID_TOKEN");
          setErrorMessage(mapFirebaseAuthError(err, "Failed to verify email link."));
        } finally {
          if (!cancelled) setIsApplyingCode(false);
        }
        return;
      }

      // 2. If user returned from Firebase's default hosted action handler without oobCode,
      // reload currentUser and sync verification automatically if verified.
      if (!initialVerifiedEmail && !initialErrorMessage && user) {
        try {
          await reload(user);
          if (user.emailVerified && !cancelled) {
            await establishVerifiedSessionAndRedirect(user);
          }
        } catch (err) {
          console.warn("[AUTH] Auto verification check on mount failed:", err);
        }
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [oobCode, mode, initialVerifiedEmail, initialErrorMessage, establishVerifiedSessionAndRedirect]);

  async function handleCheckStatus() {
    setIsChecking(true);
    setCheckStatus(null);
    setErrorMessage(null);
    try {
      const user = auth.currentUser || (await waitForAuthUser());
      if (user) {
        await reload(user);
        if (user.emailVerified) {
          const redirected = await establishVerifiedSessionAndRedirect(user);
          if (redirected) return;
        }
        setCheckStatus("Your email is not verified yet. Please click the verification link sent to your inbox.");
      } else {
        setCheckStatus("No active sign-up session in this browser. If you already clicked the link, please sign in.");
      }
    } catch (err: unknown) {
      setCheckStatus(mapFirebaseAuthError(err, "Could not check verification status."));
    } finally {
      setIsChecking(false);
    }
  }

  async function handleResend(e: React.FormEvent) {
    e.preventDefault();
    const targetEmail = resendEmail.trim() || auth.currentUser?.email || "";
    if (!targetEmail) return;

    setIsResending(true);
    setResendStatus(null);
    setResendDevUrl(null);
    setErrorMessage(null);

    // 1. Try Firebase client sendEmailVerification if user is signed in in this browser
    try {
      const user = auth.currentUser || (await waitForAuthUser());
      if (user && user.email?.toLowerCase() === targetEmail.toLowerCase()) {
        await sendEmailVerification(user, getActionCodeSettings("/verify-email"));
        setResendStatus("A new verification link has been sent. Please check your inbox.");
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
      console.warn("[AUTH] Client sendEmailVerification failed, falling back to server action:", fbResendErr);
    }

    // 2. Fallback to server action
    const result = await resendVerificationAction({ email: targetEmail });
    setIsResending(false);

    if (result.success) {
      if (result.data.alreadyVerified) {
        setResendStatus("This email is already verified. You can sign in right away.");
      } else {
        setResendStatus("A new verification link has been sent. Please check your inbox.");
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
    } finally {
      window.location.href = "/login";
    }
  }

  if (isApplyingCode) {
    return (
      <div className="space-y-4">
        <Alert>
          <AlertDescription>Verifying your email address…</AlertDescription>
        </Alert>
      </div>
    );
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
                Your email <span className="font-semibold">{verifiedEmail}</span> has been successfully verified! You
                can now sign in to access your Project Logbook.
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

  const isExpired = errorCode === "EXPIRED_TOKEN" || errorMessage?.toLowerCase().includes("expired");

  return (
    <div className="space-y-4">
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <AlertDescription>
            {currentUserEmail ? (
              <span>
                Please check <span className="font-semibold">{currentUserEmail}</span> and click the verification link
                to activate your account.
              </span>
            ) : (
              "Please check your email and click the verification link to activate your account."
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Button
          type="button"
          onClick={handleCheckStatus}
          disabled={isChecking}
          className="w-full"
        >
          {isChecking ? "Checking status…" : "Verify again"}
        </Button>
        {checkStatus ? (
          <p className="text-xs text-center text-muted-foreground">{checkStatus}</p>
        ) : null}
      </div>

      <div className="rounded border p-4 bg-muted/30 space-y-3">
        <h3 className="text-sm font-medium">Request a new verification link</h3>
        <p className="text-xs text-muted-foreground">
          {isExpired
            ? "Your verification link has expired. Enter your email to receive a fresh link."
            : "Enter your registered college email address to receive a new verification link."}
        </p>

        <form onSubmit={handleResend} className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="resend-email" className="text-xs">
              College email
            </Label>
            <Input
              id="resend-email"
              type="email"
              placeholder="e.g. student@apcoer.edu.in"
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
              required
            />
          </div>

          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={isResending || cooldown > 0 || !resendEmail.trim()}
            className="w-full"
          >
            {isResending
              ? "Sending…"
              : cooldown > 0
                ? `Resend available in ${cooldown}s`
                : "Resend verification email"}
          </Button>
        </form>

        {resendStatus ? (
          <Alert className="mt-2">
            <AlertDescription className="text-xs">{resendStatus}</AlertDescription>
          </Alert>
        ) : null}

        {resendDevUrl ? (
          <Alert className="mt-2">
            <AlertDescription className="text-xs">
              <span className="font-medium">Dev link:</span>{" "}
              <Link className="underline" href={resendDevUrl}>
                Verify my email
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button asChild variant="outline" className="w-full">
          <Link href="/login">Back to sign in</Link>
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
