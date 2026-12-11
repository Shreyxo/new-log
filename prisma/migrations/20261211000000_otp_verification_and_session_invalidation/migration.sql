-- AlterTable: Add tokenVersion for session invalidation on password reset
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;

-- Backfill existing users so nobody is locked out by email verification
UPDATE "User"
SET
  "emailVerified" = COALESCE("emailVerified", "emailVerifiedAt", NOW()),
  "emailVerifiedAt" = COALESCE("emailVerifiedAt", "emailVerified", NOW())
WHERE "emailVerified" IS NULL OR "emailVerifiedAt" IS NULL;

-- AlterTable: Track OTP attempt counts on EmailVerificationToken and PasswordResetToken
ALTER TABLE "EmailVerificationToken" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PasswordResetToken" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;

-- DropIndex: 6-digit OTP hashes are scoped per user/purpose and must not have a global unique constraint
DROP INDEX IF EXISTS "EmailVerificationToken_tokenHash_key";
DROP INDEX IF EXISTS "PasswordResetToken_tokenHash_key";

-- CreateIndex: Fast lookups for 60s cooldowns and daily reset code limits
CREATE INDEX IF NOT EXISTS "EmailVerificationToken_userId_createdAt_idx" ON "EmailVerificationToken"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "PasswordResetToken_userId_createdAt_idx" ON "PasswordResetToken"("userId", "createdAt");
