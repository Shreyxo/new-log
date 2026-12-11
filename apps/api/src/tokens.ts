import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Cryptographically secure 6-digit OTP generation and hashing for
 * signup email verification and password reset.
 *
 * Signup and reset codes are kept separate both by table and by purpose
 * prefix in the hash. Only SHA-256 hashes are persisted.
 */

export type OtpPurpose = "SIGNUP" | "RESET";

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const PASSWORD_RESET_DAILY_LIMIT = 5;
export const PASSWORD_RESET_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(OTP_LENGTH, "0");
}

export function hashOtp(userId: string, purpose: OtpPurpose, otp: string): string {
  return createHash("sha256")
    .update(`${purpose}:${userId}:${otp.trim()}`)
    .digest("hex");
}

export function verifyOtpHash(
  userId: string,
  purpose: OtpPurpose,
  otp: string,
  expectedHash: string,
): boolean {
  const actual = Buffer.from(hashOtp(userId, purpose, otp), "hex");
  let expected: Buffer;
  try {
    expected = Buffer.from(expectedHash, "hex");
  } catch {
    return false;
  }
  if (actual.length === 0 || actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

export function expiresIn(ttlMs: number, from: Date = new Date()): Date {
  return new Date(from.getTime() + ttlMs);
}
