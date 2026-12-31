export interface AuthPolicy {
  temporaryEmailVerificationBypass: boolean;
  requireEmailVerificationSetting: boolean;
  studentVerificationRequired: boolean;
  autoVerifyOnBypass: boolean;
  emailRecoveryEnabled: boolean;
}

export function isTemporaryVerificationBypassEnabled(): boolean {
  const raw = process.env.TEMP_DISABLE_EMAIL_VERIFICATION?.trim().toLowerCase();
  return raw === "true";
}

export function getAuthPolicy(): AuthPolicy {
  const temporaryBypass = isTemporaryVerificationBypassEnabled();
  const requireSetting = process.env.REQUIRE_EMAIL_VERIFICATION !== "false";

  return {
    temporaryEmailVerificationBypass: temporaryBypass,
    requireEmailVerificationSetting: requireSetting,
    studentVerificationRequired: !temporaryBypass && requireSetting,
    autoVerifyOnBypass: !temporaryBypass && !requireSetting,
    emailRecoveryEnabled: !temporaryBypass,
  };
}
