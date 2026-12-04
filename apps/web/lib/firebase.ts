import { FirebaseError, initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getAuth, onIdTokenChanged, sendEmailVerification, type ActionCodeSettings, type Auth, type User } from "firebase/auth";

export type FirebaseClientConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
};

/**
 * Reads and validates all six required NEXT_PUBLIC_FIREBASE_* environment variables.
 * Uses static property access so Next.js inlines client env vars at build time.
 * Never falls back to any hardcoded or production Firebase project configuration.
 */
export function getFirebaseClientConfig(): FirebaseClientConfig {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim();
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim();
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
  const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim();
  const messagingSenderId = process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim();
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim();

  const missing: string[] = [];
  if (!apiKey) missing.push("NEXT_PUBLIC_FIREBASE_API_KEY");
  if (!authDomain) missing.push("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN");
  if (!projectId) missing.push("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
  if (!storageBucket) missing.push("NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET");
  if (!messagingSenderId) missing.push("NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID");
  if (!appId) missing.push("NEXT_PUBLIC_FIREBASE_APP_ID");

  if (missing.length > 0) {
    throw new Error(
      `Missing required Firebase client environment variable(s): ${missing.join(", ")}. Refusing to fall back to any default or production Firebase project.`,
    );
  }

  return {
    apiKey: apiKey!,
    authDomain: authDomain!,
    projectId: projectId!,
    storageBucket: storageBucket!,
    messagingSenderId: messagingSenderId!,
    appId: appId!,
  };
}

function hasAllClientVars(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim(),
  );
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (cachedApp) return cachedApp;
  const config = getFirebaseClientConfig();
  const existing = getApps().find((a) => a.options.projectId === config.projectId);
  if (existing) {
    cachedApp = existing;
    return existing;
  }
  if (getApps().length > 0) {
    const active = getApp();
    if (active.options.projectId && active.options.projectId !== config.projectId) {
      throw new Error(
        `Firebase client project mismatch: initialized app (${active.options.projectId}) does not match NEXT_PUBLIC_FIREBASE_PROJECT_ID (${config.projectId}).`,
      );
    }
    cachedApp = active;
    return active;
  }
  cachedApp = initializeApp(config);
  return cachedApp;
}

export function getFirebaseAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  const appInstance = getFirebaseApp();
  cachedAuth = getAuth(appInstance);
  return cachedAuth;
}

export const auth: Auth = (() => {
  if (typeof window !== "undefined" || hasAllClientVars()) {
    return getFirebaseAuth();
  }

  // Defer failure on server/test module import when client env vars are absent,
  // while still failing fast with a clear config error if any auth operation runs.
  return new Proxy({} as Auth, {
    get(_target, prop) {
      const realAuth = getFirebaseAuth();
      const value = Reflect.get(realAuth, prop, realAuth);
      return typeof value === "function" ? value.bind(realAuth) : value;
    },
  });
})();

const app: FirebaseApp | undefined = (() => {
  if (typeof window !== "undefined" || hasAllClientVars()) {
    return getFirebaseApp();
  }
  return undefined;
})();

// Synchronization state management
let sessionSyncUnsubscribe: (() => void) | null = null;
let lastSyncedIdToken: string | null = null;
let activeSyncPromise: Promise<boolean> | null = null;
let isSigningOut = false;

/**
 * Synchronizes a client Firebase ID token to the server HTTP-only session cookie (__session).
 * Deduplicates in-flight calls and avoids redundant server roundtrips when the token has not changed.
 */
export async function syncFirebaseSession(idToken: string): Promise<boolean> {
  if (!idToken || typeof idToken !== "string" || !idToken.trim()) {
    return false;
  }

  // Prevent sync calls while logout is in progress
  if (isSigningOut) {
    return false;
  }

  // If this exact token was already synced successfully, avoid redundant requests
  if (idToken === lastSyncedIdToken) {
    return true;
  }

  // If a sync is already in flight for this token, join that promise
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    try {
      const res = await fetch("/api/auth/firebase-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idToken }),
      });

      if (res.ok) {
        lastSyncedIdToken = idToken;
        return true;
      }
      return false;
    } catch (error) {
      console.error("[AUTH] Failed to synchronize Firebase session cookie:", error);
      return false;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

/**
 * Clears the server session cookie (__session).
 * Sets isSigningOut flag to prevent concurrent sync races during sign-out.
 */
export async function clearFirebaseSession(): Promise<boolean> {
  isSigningOut = true;
  lastSyncedIdToken = null;
  try {
    const res = await fetch("/api/auth/firebase-session", {
      method: "DELETE",
    });
    return res.ok;
  } catch (error) {
    console.error("[AUTH] Failed to clear Firebase session cookie:", error);
    return false;
  } finally {
    isSigningOut = false;
  }
}

export function getActionCodeSettings(
  path: "/verify-email" | "/reset-password" | "/auth/action",
): ActionCodeSettings | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const parsed = new URL(window.location.origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    return {
      url: `${parsed.origin}${path}`,
      handleCodeInApp: false,
    };
  } catch {
    return undefined;
  }
}

export type VerificationStage =
  | "signup_initial"
  | "signup_resend"
  | "login_resend"
  | "verify_email_resend";

export type VerificationEmailOptions = {
  authInstance?: Auth;
  sendEmailVerificationFn?: (
    user: User,
    actionCodeSettings?: ActionCodeSettings,
  ) => Promise<void>;
  actionCodeSettings?: ActionCodeSettings;
};

export type ClientVerificationResult =
  | { status: "sent" }
  | { status: "already_verified" }
  | { status: "fallback_required"; reason: "NO_ACTIVE_FIREBASE_USER" | "EMAIL_MISMATCH" }
  | { status: "error"; code: string; message: string; isRateLimited: boolean };

function extractFirebaseErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code?: unknown }).code ?? "");
  }
  return "";
}

/**
 * Calls Firebase Client SDK `sendEmailVerification` and logs structured, secret-free
 * diagnostics if Firebase rejects or skips verification delivery.
 */
export async function sendFirebaseVerificationEmail(
  user: User | null | undefined,
  stage: VerificationStage,
  expectedEmail?: string,
  options?: VerificationEmailOptions,
): Promise<{ alreadyVerified?: boolean }> {
  const firebaseAuth = options?.authInstance ?? getFirebaseAuth();
  const projectId = firebaseAuth.app.options.projectId ?? null;
  const authDomain = firebaseAuth.app.options.authDomain ?? null;
  const origin = typeof window !== "undefined" ? window.location.origin : null;

  if (!user) {
    console.warn("[FIREBASE_EMAIL_VERIFICATION]", {
      stage,
      reason: "NO_ACTIVE_FIREBASE_USER",
      projectId,
      authDomain,
      origin,
      hasCurrentUser: Boolean(firebaseAuth.currentUser),
      emailVerified: firebaseAuth.currentUser?.emailVerified ?? null,
    });
    const err = new Error("No active Firebase user in browser session.") as Error & { code?: string };
    err.code = "NO_ACTIVE_FIREBASE_USER";
    throw err;
  }

  if (expectedEmail && user.email?.toLowerCase() !== expectedEmail.trim().toLowerCase()) {
    console.warn("[FIREBASE_EMAIL_VERIFICATION]", {
      stage,
      reason: "EMAIL_MISMATCH",
      projectId,
      authDomain,
      origin,
      hasCurrentUser: Boolean(firebaseAuth.currentUser),
      emailVerified: user.emailVerified ?? null,
    });
    const err = new Error("Active Firebase session does not match requested email.") as Error & { code?: string };
    err.code = "EMAIL_MISMATCH";
    throw err;
  }

  if (user.emailVerified) {
    return { alreadyVerified: true };
  }

  const sendFn = options?.sendEmailVerificationFn ?? sendEmailVerification;
  const actionSettings = options?.actionCodeSettings ?? getActionCodeSettings("/verify-email");

  try {
    await sendFn(user, actionSettings);
    return { alreadyVerified: false };
  } catch (error: unknown) {
    if (error instanceof FirebaseError) {
      console.error("[FIREBASE_EMAIL_VERIFICATION]", {
        stage,
        code: error.code,
        message: error.message,
        projectId,
        authDomain,
        origin,
        hasCurrentUser: Boolean(firebaseAuth.currentUser),
        emailVerified: firebaseAuth.currentUser?.emailVerified ?? user.emailVerified ?? null,
      });
    } else {
      console.error("[FIREBASE_EMAIL_VERIFICATION]", {
        stage,
        code: extractFirebaseErrorCode(error) || undefined,
        errorType: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message : String(error),
        projectId,
        authDomain,
        origin,
        hasCurrentUser: Boolean(firebaseAuth.currentUser),
        emailVerified: firebaseAuth.currentUser?.emailVerified ?? user.emailVerified ?? null,
      });
    }
    throw error;
  }
}

/**
 * Primary verification email helper used across auth forms.
 * - Falls back to the backend ONLY when there is no matching active Firebase client session.
 * - Surfaces safe, specific Firebase errors instead of masking them with generic backend errors.
 */
export async function resendClientVerificationEmail(
  user: User | null | undefined,
  stage: VerificationStage,
  expectedEmail?: string,
  options?: VerificationEmailOptions,
): Promise<ClientVerificationResult> {
  try {
    const res = await sendFirebaseVerificationEmail(user, stage, expectedEmail, options);
    if (res.alreadyVerified) {
      return { status: "already_verified" };
    }
    return { status: "sent" };
  } catch (error: unknown) {
    const code = extractFirebaseErrorCode(error);
    if (code === "NO_ACTIVE_FIREBASE_USER" || code === "EMAIL_MISMATCH") {
      return { status: "fallback_required", reason: code };
    }
    return {
      status: "error",
      code: code || "UNKNOWN",
      message: mapFirebaseAuthError(
        error,
        "Could not send verification email via Firebase Authentication. Please try again.",
      ),
      isRateLimited: code === "auth/too-many-requests",
    };
  }
}

const FIREBASE_ERROR_MESSAGES: Record<string, string> = {
  "auth/email-already-in-use": "An account with this email already exists. Please sign in or use a different email.",
  "auth/invalid-email": "Please enter a valid email address.",
  "auth/weak-password": "Password is too weak. Please use at least 8 characters.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/network-request-failed": "Network error while contacting authentication service. Please check your connection and try again.",
  "auth/invalid-credential": "Could not sign you in. Check your email and password.",
  "auth/wrong-password": "Could not sign you in. Check your email and password.",
  "auth/user-not-found": "No account found with this email address.",
  "auth/user-disabled": "This account has been deactivated. Please contact your HOD.",
  "auth/user-token-expired": "Your session has expired. Please sign in again to send a verification email.",
  "auth/invalid-action-code": "This link is invalid or has already been used.",
  "auth/expired-action-code": "This link has expired. Please request a new one.",
  "auth/api-key-not-valid": "Firebase authentication is misconfigured (invalid API key). Please contact the administrator.",
  "auth/invalid-api-key": "Firebase authentication is misconfigured (invalid API key). Please contact the administrator.",
  "auth/unauthorized-domain": "This domain is not authorized for Firebase authentication. Please ask an administrator to authorize it in Firebase.",
  "auth/unauthorized-continue-uri": "Verification redirect URL domain is not authorized in Firebase Authentication. Please ask an administrator to update authorized domains.",
  "auth/invalid-continue-uri": "Verification redirect URL is invalid. Please reload the page and try again.",
  "auth/app-not-authorized": "This application is not authorized to use Firebase authentication for this project.",
  "auth/operation-not-allowed": "Email verification or email/password authentication is currently disabled in Firebase.",
};

export function mapFirebaseAuthError(error: unknown, fallback = "Authentication request failed. Please try again."): string {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
  if (code && FIREBASE_ERROR_MESSAGES[code]) {
    return FIREBASE_ERROR_MESSAGES[code];
  }
  if (error instanceof Error && error.message && !error.message.startsWith("Firebase:")) {
    return error.message;
  }
  return fallback;
}

/**
 * Listens to client auth state and token changes, keeping the server session cookie in sync.
 * Guarantees singleton listener initialization and provides clean unsubscribe.
 */
export function initSessionSync(): () => void {
  // Singleton protection: return active unsubscribe if listener is already registered
  if (sessionSyncUnsubscribe) {
    return sessionSyncUnsubscribe;
  }

  let unsubscribe: () => void = () => {};
  try {
    const firebaseAuth = getFirebaseAuth();
    unsubscribe = onIdTokenChanged(firebaseAuth, async (user: User | null) => {
      if (isSigningOut) {
        return;
      }

      if (user) {
        if (!user.emailVerified) {
          return;
        }
        try {
          const idToken = await user.getIdToken();
          await syncFirebaseSession(idToken);
        } catch (err) {
          console.warn("[AUTH] Failed to get refreshed ID token for session sync:", err);
        }
      } else {
        if (lastSyncedIdToken !== null) {
          await clearFirebaseSession();
        }
      }
    });
  } catch (err) {
    console.warn("[AUTH] Could not register Firebase session sync listener:", err);
  }

  sessionSyncUnsubscribe = () => {
    unsubscribe();
    sessionSyncUnsubscribe = null;
    lastSyncedIdToken = null;
  };

  return sessionSyncUnsubscribe;
}

/**
 * Resets the session sync state. Primarily used in test suites.
 */
export function resetSessionSyncForTesting(): void {
  if (sessionSyncUnsubscribe) {
    sessionSyncUnsubscribe();
    sessionSyncUnsubscribe = null;
  }
  lastSyncedIdToken = null;
  activeSyncPromise = null;
  isSigningOut = false;
  cachedApp = null;
  cachedAuth = null;
}

export default app;
