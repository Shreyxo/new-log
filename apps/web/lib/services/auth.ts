import { BackendApiError, backendSystemApi } from "@/lib/backend-api";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import type { Role } from "@/lib/constants";
import { getAuthPolicy } from "@/lib/auth-policy";

/** Typed, user-safe failure surfaced by server actions. */
export class AuthError extends Error {
  constructor(
    public code:
      | "INVALID_INPUT"
      | "INVALID_CREDENTIALS"
      | "EMAIL_DOMAIN"
      | "EMAIL_TAKEN"
      | "ROLL_TAKEN"
      | "INVALID_TOKEN"
      | "EXPIRED_TOKEN"
      | "TOO_MANY_ATTEMPTS"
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
  tokenVersion: number;
};

export type AuthResult =
  | { ok: true; user: SessionUser }
  | { ok: false; reason: "INVALID_CREDENTIALS" | "EMAIL_NOT_VERIFIED" | "ACCOUNT_INACTIVE" | "RATE_LIMITED" };

export function emailVerificationRequired(): boolean {
  return getAuthPolicy().studentVerificationRequired;
}

function toAuthError(error: unknown): never {
  if (error instanceof BackendApiError && error.code) {
    // Server-configuration failures must not surface to anonymous users as
    // "Authentication required." (which reads like a missing session).
    if (error.code === "INTERNAL_AUTH_FAILED" || error.code === "API_NOT_CONFIGURED" || error.code === "BACKEND_UNREACHABLE") {
      throw new AuthError(
        "EMAIL_FAILED",
        "This service is temporarily unavailable. Please try again later or contact the administrator.",
      );
    }
    throw new AuthError(error.code as AuthError["code"], error.message);
  }
  if (error instanceof Error) {
    throw new AuthError("INVALID_INPUT", error.message);
  }
  throw new AuthError("INVALID_INPUT", String(error));
}

/** Student self-registration via the backend API (emails 6-digit OTP). */
export async function signupStudent(input: unknown): Promise<{
  userId: string;
  email: string;
  verificationRequired: boolean;
  message: string;
}> {
  try {
    return await backendSystemApi<{
      userId: string;
      email: string;
      verificationRequired: boolean;
      message: string;
    }>("/v1/auth/signup", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Credentials check used by NextAuth's `authorize`. */
export async function authenticate(email: string, password: string): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();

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

    const passwordOk = await bcrypt.compare(password, user.passwordHash);
    if (!passwordOk) {
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }

    const isStaff = user.role === "GUIDE" || user.role === "HOD" || user.createdVia === "HOD_CREATED";
    if (!isStaff && getAuthPolicy().studentVerificationRequired && !user.emailVerified && !user.emailVerifiedAt) {
      return { ok: false, reason: "EMAIL_NOT_VERIFIED" };
    }

    return {
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role as Role,
        tokenVersion: user.tokenVersion,
      },
    };
  } catch (dbError) {
    console.error("[AUTH] Direct DB authentication error:", dbError);
    return { ok: false, reason: "INVALID_CREDENTIALS" };
  }
}

/** Verifies signup using email, password, and 6-digit OTP. */
export async function verifyEmailOtp(input: unknown): Promise<{
  email: string;
  alreadyVerified?: boolean;
}> {
  try {
    return await backendSystemApi<{ email: string; alreadyVerified?: boolean }>("/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Resends a 6-digit signup verification OTP (60s cooldown). */
export async function resendVerificationEmail(input: unknown): Promise<{
  success: true;
  message: string;
  alreadyVerified?: boolean;
}> {
  try {
    return await backendSystemApi<{
      success: true;
      message: string;
      alreadyVerified?: boolean;
    }>("/v1/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Requests a 6-digit password reset OTP (enumeration-safe). */
export async function requestPasswordReset(input: unknown): Promise<{
  success: true;
  message: string;
}> {
  try {
    return await backendSystemApi<{ success: true; message: string }>("/v1/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify(input),
    });
  } catch (error) {
    toAuthError(error);
  }
}

/** Completes a password reset with email + 6-digit OTP + new password. */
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
