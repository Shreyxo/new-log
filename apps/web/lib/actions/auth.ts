"use server";

import { BackendApiError } from "@/lib/backend-api";
import {
  AuthError,
  requestPasswordReset,
  resetPassword,
  resendVerificationEmail,
  signupStudent,
  signupStudentFirebase,
  syncEmailVerification,
} from "@/lib/services/auth";
import { RATE_LIMITS, rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";

/**
 * Server actions for the auth forms. They always return
 * `{ success, data?, error? }` and never throw to the client.
 */
export type ActionResult<T = undefined> =
  | { success: true; data: T }
  | { success: false; error: string };

function messageOf(action: string, error: unknown): string {
  if (error instanceof AuthError) {
    if (error.code === "EMAIL_FAILED") {
      console.error("[AUTH_ACTION] Domain email failure", {
        action,
        code: error.code,
      });
    }
    return error.message;
  }

  if (error instanceof BackendApiError) {
    console.error("[AUTH_ACTION] Backend proxy failure", {
      action,
      requestId: error.requestId,
      status: error.status,
      code: error.code ?? "NONE",
    });
    return "Something went wrong. Please try again.";
  }

  console.error("[AUTH_ACTION] Unexpected failure", {
    action,
    errorName: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message.slice(0, 200) : "Unknown error",
  });
  return "Something went wrong. Please try again.";
}

async function runRateLimitedAuthAction<T>(
  action: string,
  rateKeyPrefix: string,
  windowCfg: { limit: number; windowMs: number },
  rateLimitMessage: string,
  fn: () => Promise<T>,
): Promise<ActionResult<T>> {
  try {
    const ip = clientIp();
    const limit = await rateLimit(
      `${rateKeyPrefix}:${ip}`,
      windowCfg.limit,
      windowCfg.windowMs,
      { sensitive: true },
    );
    if (!limit.ok) {
      if (limit.unavailable) {
        console.error("[AUTH_ACTION] Distributed rate limiter unavailable (fail closed)", {
          action,
          stage: "rate_limit",
        });
      }
      return { success: false, error: rateLimitMessage };
    }

    const data = await fn();
    return { success: true, data };
  } catch (error) {
    return { success: false, error: messageOf(action, error) };
  }
}

export async function signUpAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; verificationUrl?: string; message: string }>> {
  return runRateLimitedAuthAction(
    "signUpAction",
    "signup",
    RATE_LIMITS.signup,
    "Too many sign-up attempts. Please try again later.",
    () => signupStudent(input),
  );
}

export async function signUpFirebaseAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; message: string }>> {
  return runRateLimitedAuthAction(
    "signUpFirebaseAction",
    "signup",
    RATE_LIMITS.signup,
    "Too many sign-up attempts. Please try again later.",
    () => signupStudentFirebase(input),
  );
}

export async function syncEmailVerificationAction(
  idToken: string,
): Promise<ActionResult<{ success: boolean; email: string; alreadyVerified?: boolean }>> {
  return runRateLimitedAuthAction(
    "syncEmailVerificationAction",
    "sync-verify",
    RATE_LIMITS.resendVerification,
    "Too many verification requests. Please try again later.",
    () => syncEmailVerification(idToken),
  );
}

export async function resendVerificationAction(
  input: unknown,
): Promise<ActionResult<{ success: true; message: string; alreadyVerified?: boolean; verificationUrl?: string }>> {
  return runRateLimitedAuthAction(
    "resendVerificationAction",
    "resend-verify",
    RATE_LIMITS.resendVerification,
    "Too many verification requests. Please try again later.",
    () => resendVerificationEmail(input),
  );
}

export async function requestPasswordResetAction(
  input: unknown,
): Promise<ActionResult<{ success: true; message: string; resetUrl?: string }>> {
  return runRateLimitedAuthAction(
    "requestPasswordResetAction",
    "reset",
    RATE_LIMITS.passwordReset,
    "Too many requests. Please try again later.",
    () => requestPasswordReset(input),
  );
}

export async function resetPasswordAction(input: unknown): Promise<ActionResult<{ message: string }>> {
  return runRateLimitedAuthAction(
    "resetPasswordAction",
    "reset-complete",
    RATE_LIMITS.passwordReset,
    "Too many requests. Please try again later.",
    () => resetPassword(input),
  );
}
