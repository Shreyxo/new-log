import { BackendApiError, backendSystemApi } from "@/lib/backend-api";
import { isFirebaseAdminConfigured, verifyFirebaseIdToken } from "@/lib/firebase-admin";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import type { Role } from "@/lib/constants";
import { isRole } from "@/lib/roles";

/** Typed, user-safe failure surfaced by server actions. */
export class AuthError extends Error {
  constructor(
    public code:
      | "INVALID_INPUT"
      | "EMAIL_DOMAIN"
      | "EMAIL_TAKEN"
      | "ROLL_TAKEN"
      | "INVALID_TOKEN"
      | "EXPIRED_TOKEN"
      | "ALREADY_VERIFIED"
      | "USER_NOT_FOUND"
      | "EMAIL_FAILED"
      | "RATE_LIMITED",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
};

export type AuthResult =
  | { ok: true; user: SessionUser }
  | { ok: false; reason: "INVALID_CREDENTIALS" | "EMAIL_NOT_VERIFIED" | "ACCOUNT_INACTIVE" | "MIGRATED_TO_FIREBASE" | "RATE_LIMITED" };

/**
 * Demo kill-switch for email verification (default ON, per master prompt rule
 * 11). Set REQUIRE_EMAIL_VERIFICATION="false" to let new accounts log in
 * immediately without a verification mail; flip it back to restore the normal
 * flow. Read at call time so tests can toggle it.
 */
export function emailVerificationRequired(): boolean {
  return process.env.REQUIRE_EMAIL_VERIFICATION !== "false";
}

function getWebOrigin(): string | undefined {
  if (process.env.NEXTAUTH_URL) {
    return process.env.NEXTAUTH_URL.replace(/\/$/, "");
  }
  if (process.env.VERCEL_ENV !== "preview" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`.replace(/\/$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`.replace(/\/$/, "");
  }
  return undefined;
}

const DOMAIN_AUTH_ERROR_CODES = new Set<string>([
  "INVALID_INPUT",
  "EMAIL_DOMAIN",
  "EMAIL_TAKEN",
  "ROLL_TAKEN",
  "INVALID_TOKEN",
  "EXPIRED_TOKEN",
  "ALREADY_VERIFIED",
  "USER_NOT_FOUND",
  "EMAIL_FAILED",
  "RATE_LIMITED",
]);

function toAuthError(error: unknown): never {
  if (error instanceof BackendApiError) {
    // Preserve typed domain failures (and EMAIL_FAILED) for user-safe display;
    // let unexpected 5xx / config / unreachable failures propagate cleanly so server actions log them.
    if (error.code && DOMAIN_AUTH_ERROR_CODES.has(error.code) && (error.status < 500 || error.code === "EMAIL_FAILED")) {
      throw new AuthError(error.code as AuthError["code"], error.message);
    }
    throw error;
  }
  if (error instanceof AuthError) {
    throw error;
  }
  throw error;
}

/** Student self-registration via the backend API. */
export async function signupStudent(input: unknown): Promise<{
  userId: string;
  verificationUrl?: string;
  message: string;
}> {
  try {
    const webUrl = getWebOrigin();
    const payload = {
      ...(typeof input === "object" && input !== null ? input : {}),
      ...(webUrl ? { webUrl } : {}),
    };
    return await backendSystemApi<{ userId: string; verificationUrl?: string; message: string }>("/v1/auth/signup", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Credentials check used by NextAuth's `authorize`. */
export async function authenticate(email: string, password: string): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();

  // 1. Try Backend API first if configured and available
  try {
    return await backendSystemApi<AuthResult>("/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: normalizedEmail, password }),
    });
  } catch (error) {
    console.warn(
      "[AUTH] Backend API unavailable or failed, attempting direct DB authentication:",
      error instanceof Error ? error.message : String(error),
    );
  }

  // 2. Direct DB verification fallback (works everywhere without needing external API server)
  try {
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user) {
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }

    if (!user.active) {
      return { ok: false, reason: "ACCOUNT_INACTIVE" };
    }

    if (user.firebaseUid) {
      return { ok: false, reason: "MIGRATED_TO_FIREBASE" };
    }

    const isStaff = user.role === "GUIDE" || user.role === "HOD" || user.createdVia === "HOD_CREATED";
    if (!isStaff && emailVerificationRequired() && !user.emailVerified && !user.emailVerifiedAt) {
      return { ok: false, reason: "EMAIL_NOT_VERIFIED" };
    }

    const passwordOk = await bcrypt.compare(password, user.passwordHash);
    if (!passwordOk) {
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }

    return {
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role as Role,
      },
    };
  } catch (dbError) {
    console.error("[AUTH] Direct DB authentication error:", dbError);
    return { ok: false, reason: "INVALID_CREDENTIALS" };
  }
}

/** Firebase ID Token check used by NextAuth's `authorize`. */
export async function authenticateWithFirebase(idToken: string): Promise<AuthResult> {
  try {
    return await backendSystemApi<AuthResult>("/v1/auth/firebase-login", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    });
  } catch (error) {
    const isConnectivityError =
      error instanceof BackendApiError &&
      (error.code === "BACKEND_UNREACHABLE" || error.code === "API_NOT_CONFIGURED");
    if (!isConnectivityError || !isFirebaseAdminConfigured()) {
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }

    // Fallback: verify Firebase ID token directly when backend API is unreachable
    try {
      const verified = await verifyFirebaseIdToken(idToken, true);
      if (!verified.success) {
        return { ok: false, reason: "INVALID_CREDENTIALS" };
      }

      const { uid, email, emailVerified } = verified.token;
      const normalizedEmail = email.trim().toLowerCase();

      let user = await prisma.user.findUnique({ where: { firebaseUid: uid } });
      if (!user) {
        const userByEmail = await prisma.user.findUnique({ where: { email: normalizedEmail } });
        if (userByEmail) {
          if (userByEmail.firebaseUid && userByEmail.firebaseUid !== uid) {
            return { ok: false, reason: "INVALID_CREDENTIALS" };
          }
          if (!emailVerified) {
            return { ok: false, reason: "EMAIL_NOT_VERIFIED" };
          }
          const now = new Date();
          await prisma.user.updateMany({
            where: { id: userByEmail.id, firebaseUid: null },
            data: {
              firebaseUid: uid,
              ...(!userByEmail.emailVerified ? { emailVerified: now, emailVerifiedAt: now } : {}),
            },
          });
          user = await prisma.user.findUnique({ where: { id: userByEmail.id } });
        }
      }

      if (!user || !isRole(user.role)) {
        return { ok: false, reason: "INVALID_CREDENTIALS" };
      }
      if (!user.active) {
        return { ok: false, reason: "ACCOUNT_INACTIVE" };
      }
      const isStaff = user.role === "GUIDE" || user.role === "HOD" || user.createdVia === "HOD_CREATED";
      if (!isStaff && emailVerificationRequired() && !user.emailVerified && !user.emailVerifiedAt && !emailVerified) {
        return { ok: false, reason: "EMAIL_NOT_VERIFIED" };
      }

      return {
        ok: true,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      };
    } catch (fallbackError) {
      console.error("[AUTH] Direct Firebase fallback error:", fallbackError);
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }
  }
}

/** Student self-registration via Firebase token. */
export async function signupStudentFirebase(input: unknown): Promise<{
  userId: string;
  message: string;
}> {
  try {
    return await backendSystemApi<{ userId: string; message: string }>("/v1/auth/signup-firebase", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Synchronizes Firebase email verification status into PostgreSQL. */
export async function syncEmailVerification(idToken: string): Promise<{
  success: boolean;
  email: string;
  alreadyVerified?: boolean;
}> {
  try {
    return await backendSystemApi<{ success: boolean; email: string; alreadyVerified?: boolean }>(
      "/v1/auth/sync-email-verification",
      {
        method: "POST",
        body: JSON.stringify({ idToken }),
      },
    );
  } catch (error) {
    toAuthError(error);
  }
}

/** Consumes a single-use email verification token. */
export async function verifyEmail(rawToken: string): Promise<{ email: string; alreadyVerified?: boolean }> {
  try {
    return await backendSystemApi<{ email: string; alreadyVerified?: boolean }>("/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: rawToken }),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Resends a verification email. */
export async function resendVerificationEmail(input: unknown): Promise<{
  success: true;
  message: string;
  alreadyVerified?: boolean;
  verificationUrl?: string;
}> {
  try {
    const webUrl = getWebOrigin();
    const payload = {
      ...(typeof input === "object" && input !== null ? input : {}),
      ...(webUrl ? { webUrl } : {}),
    };
    return await backendSystemApi<{
      success: true;
      message: string;
      alreadyVerified?: boolean;
      verificationUrl?: string;
    }>("/v1/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Starts a password reset via the backend API. */
export async function requestPasswordReset(input: unknown): Promise<{
  success: true;
  message: string;
  resetUrl?: string;
}> {
  try {
    const webUrl = getWebOrigin();
    const payload = {
      ...(typeof input === "object" && input !== null ? input : {}),
      ...(webUrl ? { webUrl } : {}),
    };
    return await backendSystemApi<{ success: true; message: string; resetUrl?: string }>("/v1/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Completes a password reset with a single-use token. */
export async function resetPassword(input: unknown): Promise<{
  success: true;
  message: string;
}> {
  try {
    return await backendSystemApi<{ success: true; message: string }>("/v1/auth/reset-password", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}
