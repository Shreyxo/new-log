import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { toJson } from "../json.js";
import { ApiDomainError } from "../errors.js";
import { hashPassword, verifyPassword } from "../password.js";
import { getAuthPolicy } from "../auth-policy.js";
import {
  sendEmail,
  buildVerificationEmail,
  buildPasswordResetEmail,
} from "../email.js";
import {
  generateOtp,
  hashOtp,
  verifyOtpHash,
  expiresIn,
  OTP_TTL_MS,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  PASSWORD_RESET_DAILY_LIMIT,
  PASSWORD_RESET_DAILY_WINDOW_MS,
} from "../tokens.js";
import type { Role } from "../constants.js";
import { getFirebaseAdmin, isFirebaseAdminConfigured } from "../firebase-admin.js";

export class AuthError extends ApiDomainError {
  constructor(
    public readonly code:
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
    status = 400,
  ) {
    super(code, message, status);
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

function allowedDomain(): string | null {
  const domain = process.env.ALLOWED_EMAIL_DOMAIN?.trim().toLowerCase();
  return domain ? domain : null;
}

function isAllowedEmail(email: string): boolean {
  const domain = allowedDomain();
  if (!domain) return true;
  return email.toLowerCase().endsWith(`@${domain}`);
}

export function emailVerificationRequired(): boolean {
  return getAuthPolicy().studentVerificationRequired;
}

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password is too long");

export const otpSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit verification code");

export const signupSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name").max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  rollNo: z.string().trim().min(1, "Roll number is required").max(30),
  mobile: z.string().trim().regex(/^\d{10}$/, "Mobile number must be 10 digits"),
  password: passwordSchema,
});

export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

export const verifyEmailOtpSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
  otp: otpSchema,
});

export type VerifyEmailOtpInput = z.infer<typeof verifyEmailOtpSchema>;

export const resendVerificationSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
});

export const resetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit reset code"),
  password: passwordSchema,
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

const backendAuthBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkBackendAuthRateLimit(
  key: string,
  limit = 15,
  windowMs = 5 * 60 * 1000,
): boolean {
  const now = Date.now();
  const existing = backendAuthBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    backendAuthBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= limit) {
    return false;
  }
  existing.count += 1;
  return true;
}

export function resetBackendAuthRateLimits(): void {
  backendAuthBuckets.clear();
}

async function logAction(
  input: { userId: string; action: string; entity: string; entityId: string; before?: unknown; after?: unknown },
  tx: Prisma.TransactionClient,
) {
  await tx.auditLog.create({
    data: {
      userId: input.userId,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId,
      before: input.before === undefined ? null : toJson(input.before),
      after: input.after === undefined ? null : toJson(input.after),
    },
  });
}

function getEmailDeliveryErrorMessage(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (
    msg.includes("Missing Brevo") ||
    msg.includes("BREVO_API_KEY") ||
    msg.includes("BREVO_SENDER_EMAIL") ||
    msg.includes("Missing sender address")
  ) {
    return "Email service is not configured on the server. Please contact the administrator.";
  }
  if (
    msg.includes("Brevo REST API rejected") ||
    msg.includes("401") ||
    msg.includes("403") ||
    msg.includes("unauthorized")
  ) {
    return "We could not send the email: the email provider rejected the server configuration. Please contact the administrator.";
  }
  return "We could not send the verification email. Please verify your email configuration or try again later.";
}

function isMissingEmailConfigError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    msg.includes("Missing Brevo") ||
    msg.includes("BREVO_API_KEY") ||
    msg.includes("BREVO_SENDER_EMAIL") ||
    msg.includes("Missing sender address") ||
    msg.includes("BREVO_SANDBOX must not be enabled")
  );
}

/** Student self-registration: creates unverified account and emails a 6-digit OTP. */
export async function signupStudent(input: unknown): Promise<{
  userId: string;
  email: string;
  verificationRequired: boolean;
  message: string;
}> {
  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) {
    throw new AuthError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { name, email, rollNo, mobile, password } = parsed.data;

  if (!checkBackendAuthRateLimit(`signup:${email}`, 10, 10 * 60 * 1000)) {
    throw new AuthError("RATE_LIMITED", "Too many sign-up attempts. Please try again later.", 429);
  }

  if (!isAllowedEmail(email)) {
    throw new AuthError("EMAIL_DOMAIN", `Sign up is restricted to @${allowedDomain()} email addresses`);
  }

  const existing = await prisma.user.findFirst({
    where: { OR: [{ email }, { rollNo }] },
    select: { email: true, rollNo: true },
  });
  if (existing?.email === email) throw new AuthError("EMAIL_TAKEN", "An account with this email already exists");
  if (existing?.rollNo === rollNo) throw new AuthError("ROLL_TAKEN", "This roll number is already registered");

  const passwordHash = await hashPassword(password);
  const policy = getAuthPolicy();
  const verificationRequired = policy.studentVerificationRequired;
  const markVerifiedImmediately = policy.autoVerifyOnBypass;
  const otp = generateOtp();

  const user = await prisma.$transaction(
    async (tx) => {
      const created = await tx.user.create({
        data: {
          name,
          email,
          rollNo,
          mobile,
          passwordHash,
          role: "STUDENT" satisfies Role,
          createdVia: "SELF_SIGNUP",
          ...(markVerifiedImmediately
            ? { emailVerified: new Date(), emailVerifiedAt: new Date() }
            : { emailVerified: null, emailVerifiedAt: null }),
        },
      });

      if (verificationRequired) {
        await tx.emailVerificationToken.create({
          data: {
            userId: created.id,
            tokenHash: hashOtp(created.id, "SIGNUP", otp),
            attempts: 0,
            expiresAt: expiresIn(OTP_TTL_MS),
          },
        });
      }

      await logAction(
        {
          userId: created.id,
          action: "USER_SIGNUP",
          entity: "User",
          entityId: created.id,
          after: { email, rollNo, role: "STUDENT" },
        },
        tx,
      );
      return created;
    },
    { maxWait: 10000, timeout: 20000 },
  );

  if (!verificationRequired) {
    return {
      userId: user.id,
      email: user.email,
      verificationRequired: false,
      message: "Account created successfully.",
    };
  }

  const mailContent = buildVerificationEmail({ name, otp, expiresInMinutes: 10 });

  try {
    await sendEmail({
      to: email,
      recipientName: name,
      subject: mailContent.subject,
      text: mailContent.text,
      html: mailContent.html,
    });
  } catch (error) {
    console.error(
      `[AUTH] Signup OTP email delivery failed for ${email}: ${error instanceof Error ? error.message : String(error)}`,
    );
    await prisma.$transaction(
      async (tx) => {
        await tx.emailVerificationToken.deleteMany({ where: { userId: user.id } });
        await tx.auditLog.deleteMany({ where: { userId: user.id } });
        await tx.user.delete({ where: { id: user.id } });
      },
      { maxWait: 10000, timeout: 20000 },
    );
    throw new AuthError("EMAIL_FAILED", getEmailDeliveryErrorMessage(error), 500);
  }

  return {
    userId: user.id,
    email: user.email,
    verificationRequired: true,
    message: "Your account has been created. Please enter the 6-digit verification code sent to your email.",
  };
}

/** Verifies a student's email using email, password, and single-use 6-digit OTP. */
export async function verifyEmailOtp(input: unknown): Promise<{
  email: string;
  alreadyVerified?: boolean;
}> {
  const parsed = verifyEmailOtpSchema.safeParse(input);
  if (!parsed.success) {
    throw new AuthError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { email, password, otp } = parsed.data;

  if (!checkBackendAuthRateLimit(`verify-otp:${email}`, 15, 10 * 60 * 1000)) {
    throw new AuthError("RATE_LIMITED", "Too many verification attempts. Please try again later.", 429);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      passwordHash: true,
      active: true,
      emailVerified: true,
      emailVerifiedAt: true,
    },
  });

  if (!user || !user.active) {
    throw new AuthError("INVALID_CREDENTIALS", "Invalid email, password, or verification code.");
  }

  const passwordOk = await verifyPassword(password, user.passwordHash);
  if (!passwordOk) {
    throw new AuthError("INVALID_CREDENTIALS", "Invalid email, password, or verification code.");
  }

  if (user.emailVerified || user.emailVerifiedAt) {
    return { email: user.email, alreadyVerified: true };
  }

  const tokenRecord = await prisma.emailVerificationToken.findFirst({
    where: { userId: user.id, usedAt: null },
    orderBy: { createdAt: "desc" },
  });

  if (!tokenRecord) {
    throw new AuthError("INVALID_TOKEN", "No active verification code found. Please request a new code.");
  }

  const now = new Date();
  if (tokenRecord.expiresAt.getTime() < now.getTime()) {
    await prisma.emailVerificationToken.updateMany({
      where: { id: tokenRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    throw new AuthError("EXPIRED_TOKEN", "This verification code has expired. Please request a new code.");
  }

  if (tokenRecord.attempts >= OTP_MAX_ATTEMPTS) {
    await prisma.emailVerificationToken.updateMany({
      where: { id: tokenRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    throw new AuthError(
      "TOO_MANY_ATTEMPTS",
      "Maximum verification attempts reached. Please request a new code.",
    );
  }

  const matches = verifyOtpHash(user.id, "SIGNUP", otp, tokenRecord.tokenHash);
  if (!matches) {
    const updated = await prisma.emailVerificationToken.update({
      where: { id: tokenRecord.id },
      data: {
        attempts: { increment: 1 },
        ...(tokenRecord.attempts + 1 >= OTP_MAX_ATTEMPTS ? { usedAt: now } : {}),
      },
      select: { attempts: true },
    });

    if (updated.attempts >= OTP_MAX_ATTEMPTS) {
      throw new AuthError(
        "TOO_MANY_ATTEMPTS",
        "Maximum verification attempts reached. Please request a new code.",
      );
    }

    throw new AuthError("INVALID_TOKEN", "Invalid verification code.");
  }

  await prisma.$transaction(
    async (tx) => {
      const consumed = await tx.emailVerificationToken.updateMany({
        where: {
          id: tokenRecord.id,
          usedAt: null,
          attempts: { lt: OTP_MAX_ATTEMPTS },
        },
        data: { usedAt: now },
      });

      if (consumed.count === 0) {
        throw new AuthError("INVALID_TOKEN", "This verification code is no longer valid. Please request a new code.");
      }

      await tx.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });

      await tx.user.update({
        where: { id: user.id },
        data: {
          emailVerified: now,
          emailVerifiedAt: now,
        },
      });

      await logAction(
        {
          userId: user.id,
          action: "EMAIL_VERIFIED",
          entity: "User",
          entityId: user.id,
        },
        tx,
      );
    },
    { maxWait: 10000, timeout: 20000 },
  );

  return { email: user.email };
}

/** Resends signup verification 6-digit OTP with a strict 60-second cooldown. */
export async function resendVerificationEmail(input: unknown): Promise<{
  success: true;
  message: string;
  alreadyVerified?: boolean;
}> {
  if (!getAuthPolicy().emailRecoveryEnabled) {
    throw new AuthError(
      "EMAIL_FAILED",
      "Email verification is temporarily disabled. You can sign in directly.",
      503,
    );
  }

  const parsed = resendVerificationSchema.safeParse(input);
  if (!parsed.success) {
    throw new AuthError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid email");
  }

  const { email } = parsed.data;
  if (!checkBackendAuthRateLimit(`resend:${email}`, 10, 15 * 60 * 1000)) {
    throw new AuthError("RATE_LIMITED", "Too many verification requests. Please try again later.", 429);
  }

  const user = await prisma.user.findUnique({ where: { email } });

  const genericResponse = {
    success: true as const,
    message: "If an unverified account exists with this email, a new 6-digit verification code has been sent.",
  };

  if (!user || !user.active) {
    return genericResponse;
  }

  if (user.emailVerified || user.emailVerifiedAt) {
    return {
      success: true,
      alreadyVerified: true,
      message: "Your email address is already verified. You can sign in.",
    };
  }

  const latestToken = await prisma.emailVerificationToken.findFirst({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });

  if (latestToken && latestToken.createdAt.getTime() > Date.now() - OTP_RESEND_COOLDOWN_MS) {
    throw new AuthError(
      "RATE_LIMITED",
      "Please wait 60 seconds before requesting another verification code.",
      429,
    );
  }

  const otp = generateOtp();
  const now = new Date();

  const createdToken = await prisma.$transaction(async (tx) => {
    await tx.emailVerificationToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    });

    return tx.emailVerificationToken.create({
      data: {
        userId: user.id,
        tokenHash: hashOtp(user.id, "SIGNUP", otp),
        attempts: 0,
        expiresAt: expiresIn(OTP_TTL_MS, now),
      },
    });
  });

  const mailContent = buildVerificationEmail({ name: user.name, otp, expiresInMinutes: 10 });

  try {
    await sendEmail({
      to: user.email,
      recipientName: user.name,
      subject: mailContent.subject,
      text: mailContent.text,
      html: mailContent.html,
    });
  } catch (error) {
    await prisma.emailVerificationToken.delete({ where: { id: createdToken.id } }).catch(() => {});
    console.error(
      `[AUTH] Resend verification OTP failed for ${email}: ${error instanceof Error ? error.message : String(error)}`,
    );
    throw new AuthError("EMAIL_FAILED", getEmailDeliveryErrorMessage(error), 500);
  }

  return genericResponse;
}

/** Credentials authentication for NextAuth. Blocks unverified students. */
export async function authenticate(email: string, password: string): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!checkBackendAuthRateLimit(`login:${normalizedEmail}`, 15, 5 * 60 * 1000)) {
    return { ok: false, reason: "RATE_LIMITED" };
  }

  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user) return { ok: false, reason: "INVALID_CREDENTIALS" };
  if (!user.active) return { ok: false, reason: "ACCOUNT_INACTIVE" };

  const passwordOk = await verifyPassword(password, user.passwordHash);
  if (!passwordOk) return { ok: false, reason: "INVALID_CREDENTIALS" };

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
}

/**
 * Requests a 6-digit password reset OTP.
 * Always returns the same response whether or not the email is registered.
 * Enforces 60-second cooldown and max 5 reset codes per account per day.
 */
export async function requestPasswordReset(input: unknown): Promise<{
  success: true;
  message: string;
}> {
  if (!getAuthPolicy().emailRecoveryEnabled) {
    throw new AuthError(
      "EMAIL_FAILED",
      "Password recovery via email is temporarily disabled. Please contact your administrator or HOD.",
      503,
    );
  }

  const parsed = forgotPasswordSchema.safeParse(input);
  if (!parsed.success) {
    throw new AuthError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid email");
  }
  const { email } = parsed.data;

  if (!checkBackendAuthRateLimit(`forgot:${email}`, 10, 15 * 60 * 1000)) {
    throw new AuthError("RATE_LIMITED", "Too many requests. Please try again later.", 429);
  }

  const genericResponse = {
    success: true as const,
    message: "If an account exists with this email address, a 6-digit password reset code has been sent.",
  };

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.active) {
    return genericResponse;
  }

  const now = new Date();
  const cooldownCutoff = new Date(now.getTime() - OTP_RESEND_COOLDOWN_MS);
  const dailyCutoff = new Date(now.getTime() - PASSWORD_RESET_DAILY_WINDOW_MS);

  const [recentToken, dailyCount] = await Promise.all([
    prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        createdAt: { gt: cooldownCutoff },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    }),
    prisma.passwordResetToken.count({
      where: {
        userId: user.id,
        createdAt: { gt: dailyCutoff },
      },
    }),
  ]);

  if (recentToken || dailyCount >= PASSWORD_RESET_DAILY_LIMIT) {
    return genericResponse;
  }

  const otp = generateOtp();

  const createdToken = await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    });

    return tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashOtp(user.id, "RESET", otp),
        attempts: 0,
        expiresAt: expiresIn(OTP_TTL_MS, now),
      },
    });
  });

  const mailContent = buildPasswordResetEmail({ name: user.name, otp, expiresInMinutes: 10 });

  try {
    await sendEmail({
      to: user.email,
      recipientName: user.name,
      subject: mailContent.subject,
      text: mailContent.text,
      html: mailContent.html,
    });
  } catch (error) {
    await prisma.passwordResetToken.delete({ where: { id: createdToken.id } }).catch(() => {});
    console.error(
      `[AUTH] Password reset OTP email failed for ${user.email}: ${error instanceof Error ? error.message : String(error)}`,
    );
    if (isMissingEmailConfigError(error)) {
      throw new AuthError("EMAIL_FAILED", getEmailDeliveryErrorMessage(error), 500);
    }
    return genericResponse;
  }

  return genericResponse;
}

/**
 * Completes password reset using email + 6-digit OTP + new password.
 * Invalidates all active sessions/tokens by incrementing User.tokenVersion.
 */
export async function resetPassword(input: unknown): Promise<{
  success: true;
  message: string;
}> {
  const parsed = resetPasswordSchema.safeParse(input);
  if (!parsed.success) {
    throw new AuthError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { email, otp, password } = parsed.data;

  if (!checkBackendAuthRateLimit(`reset:${email}`, 15, 15 * 60 * 1000)) {
    throw new AuthError("RATE_LIMITED", "Too many reset attempts. Please try again later.", 429);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, active: true, firebaseUid: true },
  });

  if (!user || !user.active) {
    throw new AuthError("INVALID_TOKEN", "Invalid email or reset code.");
  }

  const tokenRecord = await prisma.passwordResetToken.findFirst({
    where: { userId: user.id, usedAt: null },
    orderBy: { createdAt: "desc" },
  });

  if (!tokenRecord) {
    throw new AuthError("INVALID_TOKEN", "Invalid or expired reset code. Please request a new code.");
  }

  const now = new Date();
  if (tokenRecord.expiresAt.getTime() < now.getTime()) {
    await prisma.passwordResetToken.updateMany({
      where: { id: tokenRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    throw new AuthError("EXPIRED_TOKEN", "This reset code has expired. Please request a new code.");
  }

  if (tokenRecord.attempts >= OTP_MAX_ATTEMPTS) {
    await prisma.passwordResetToken.updateMany({
      where: { id: tokenRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    throw new AuthError(
      "TOO_MANY_ATTEMPTS",
      "Maximum reset attempts reached. Please request a new code.",
    );
  }

  const matches = verifyOtpHash(user.id, "RESET", otp, tokenRecord.tokenHash);
  if (!matches) {
    const updated = await prisma.passwordResetToken.update({
      where: { id: tokenRecord.id },
      data: {
        attempts: { increment: 1 },
        ...(tokenRecord.attempts + 1 >= OTP_MAX_ATTEMPTS ? { usedAt: now } : {}),
      },
      select: { attempts: true },
    });

    if (updated.attempts >= OTP_MAX_ATTEMPTS) {
      throw new AuthError(
        "TOO_MANY_ATTEMPTS",
        "Maximum reset attempts reached. Please request a new code.",
      );
    }

    throw new AuthError("INVALID_TOKEN", "Invalid reset code.");
  }

  const passwordHash = await hashPassword(password);

  await prisma.$transaction(
    async (tx) => {
      const consumed = await tx.passwordResetToken.updateMany({
        where: {
          id: tokenRecord.id,
          usedAt: null,
          attempts: { lt: OTP_MAX_ATTEMPTS },
        },
        data: { usedAt: now },
      });

      if (consumed.count === 0) {
        throw new AuthError("INVALID_TOKEN", "This reset code is no longer valid. Please request a new code.");
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          tokenVersion: { increment: 1 },
        },
      });

      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });

      await logAction(
        {
          userId: user.id,
          action: "PASSWORD_RESET",
          entity: "User",
          entityId: user.id,
        },
        tx,
      );
    },
    { maxWait: 10000, timeout: 20000 },
  );

  // Best-effort revocation of any legacy Firebase refresh tokens if linked
  if (user.firebaseUid && isFirebaseAdminConfigured()) {
    try {
      const { auth } = getFirebaseAdmin();
      await auth.revokeRefreshTokens(user.firebaseUid);
    } catch (err) {
      console.warn(`[AUTH] Failed to revoke Firebase tokens for userId=${user.id}:`, err);
    }
  }

  return {
    success: true,
    message: "Password reset successfully. Please sign in with your new password.",
  };
}
