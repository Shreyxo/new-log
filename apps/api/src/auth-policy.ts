export interface AuthPolicy {
  /**
   * Explicit opt-in temporary bypass for student email verification when outbound
   * email delivery is unavailable. Defaults to false.
   */
  temporaryEmailVerificationBypass: boolean;
  /** Legacy REQUIRE_EMAIL_VERIFICATION setting (defaults to true unless "false"). */
  requireEmailVerificationSetting: boolean;
  /** Whether student signup/login enforces email verification. */
  studentVerificationRequired: boolean;
  /** Whether bypassed signups may mark emailVerified immediately (never on temporary bypass). */
  autoVerifyOnBypass: boolean;
  /** Whether outbound email-dependent flows (resend / forgot-password) are enabled. */
  emailRecoveryEnabled: boolean;
}

export function isTemporaryVerificationBypassEnabled(): boolean {
  return process.env.TEMP_DISABLE_EMAIL_VERIFICATION?.trim().toLowerCase() === "true";
}

export function getAuthPolicy(): AuthPolicy {
  const temporaryBypass = isTemporaryVerificationBypassEnabled();
  const requireSetting = process.env.REQUIRE_EMAIL_VERIFICATION !== "false";

  return {
    temporaryEmailVerificationBypass: temporaryBypass,
    requireEmailVerificationSetting: requireSetting,
    studentVerificationRequired: !temporaryBypass && requireSetting,
    // Safeguard: disabling verification via temporary policy must never mark emails as verified.
    autoVerifyOnBypass: !temporaryBypass && !requireSetting,
    emailRecoveryEnabled: !temporaryBypass,
  };
}
