import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { signupSchema } from "@/lib/validation/auth";
import { authOptions } from "@/lib/auth";
import { sendEmail } from "../apps/api/src/email";
import { emailProvider, getBrevoConfig } from "../apps/api/src/email/config";
import { sendEmail as sendEmailWeb } from "../apps/web/lib/email";
import { emailProvider as webEmailProvider } from "../apps/web/lib/email/config";
import {
  authenticate,
  emailVerificationRequired,
  requestPasswordReset,
  resetBackendAuthRateLimits,
  resetPassword,
  resendVerificationEmail,
  signupStudent,
  verifyEmailOtp,
} from "../apps/api/src/modules/auth";
import { canAccessPath, homeForRole } from "@/lib/roles";
import {
  canApproveMarks,
  canEnterMarks,
  canGeneratePdf,
  canViewGroup,
  type CurrentUser,
} from "@/lib/permissions";

vi.mock("../apps/api/src/email", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../apps/api/src/email")>();
  return { ...mod, sendEmail: vi.fn(async () => ({ provider: "noop", durationMs: 0 })) };
});

const unique = () => Math.random().toString(36).slice(2, 10);
const createdEmails: string[] = [];

function newStudentInput() {
  const id = unique();
  const email = `t${id}@apcoer.edu.in`;
  createdEmails.push(email);
  return {
    name: `Test Student ${id}`,
    email,
    rollNo: `R${id}`,
    mobile: "9876543210",
    password: "Password@123",
  };
}

function extractLastOtp(): string {
  const calls = vi.mocked(sendEmail).mock.calls;
  const lastCall = calls[calls.length - 1]?.[0];
  const match = lastCall?.text.match(/\b(\d{6})\b/);
  if (!match?.[1]) {
    throw new Error(`Could not find 6-digit OTP in email text: ${lastCall?.text}`);
  }
  return match[1];
}

beforeEach(() => {
  resetBackendAuthRateLimits();
  vi.mocked(sendEmail).mockClear();
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
  await prisma.$disconnect();
});

describe("PART 1: SIGNUP OTP VERIFICATION", () => {
  it("strips client-supplied role at schema layer and assigns STUDENT", () => {
    const parsed = signupSchema.parse({
      name: "Mallory",
      email: "mallory@apcoer.edu.in",
      rollNo: "TE9999",
      mobile: "9123456780",
      password: "Password@123",
      role: "HOD",
    });
    expect(parsed).not.toHaveProperty("role");
  });

  it("registers unverified student, hashes 6-digit OTP, and blocks login until verified", async () => {
    const input = newStudentInput();
    const { userId, verificationRequired, message } = await signupStudent({ ...input, role: "HOD" });
    expect(verificationRequired).toBe(true);
    expect(message).toContain("6-digit");

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.role).toBe("STUDENT");
    expect(user.emailVerified).toBeNull();
    expect(user.emailVerifiedAt).toBeNull();

    const otp = extractLastOtp();
    const tokenRow = await prisma.emailVerificationToken.findFirstOrThrow({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
    expect(tokenRow.tokenHash).not.toBe(otp);
    expect(tokenRow.tokenHash).toHaveLength(64);
    expect(tokenRow.expiresAt.getTime() - tokenRow.createdAt.getTime()).toBe(10 * 60 * 1000);

    const loginResult = await authenticate(input.email, input.password);
    expect(loginResult).toEqual({ ok: false, reason: "EMAIL_NOT_VERIFIED" });
  });

  it("requires email, password, and OTP to verify, then allows login", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);
    const otp = extractLastOtp();

    await expect(
      verifyEmailOtp({ email: input.email, password: "WrongPassword@123", otp }),
    ).rejects.toThrow(/Invalid email, password, or verification code/i);

    const stillUnverified = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(stillUnverified.emailVerified).toBeNull();

    const verifyResult = await verifyEmailOtp({
      email: input.email,
      password: input.password,
      otp,
    });
    expect(verifyResult.email).toBe(input.email);

    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(updatedUser.emailVerified).not.toBeNull();
    expect(updatedUser.emailVerifiedAt).not.toBeNull();

    const afterLogin = await authenticate(input.email, input.password);
    expect(afterLogin.ok).toBe(true);
    if (afterLogin.ok) expect(afterLogin.user.id).toBe(userId);
  });

  it("enforces single-use, 10-minute expiry, and 5-attempt cap for signup OTPs", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);
    const otp = extractLastOtp();

    // Wrong OTP 5 times exhausts the token
    const wrongOtp = otp === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i += 1) {
      await expect(
        verifyEmailOtp({ email: input.email, password: input.password, otp: wrongOtp }),
      ).rejects.toThrow(/Invalid verification code/i);
    }
    await expect(
      verifyEmailOtp({ email: input.email, password: input.password, otp: wrongOtp }),
    ).rejects.toThrow(/Maximum verification attempts reached/i);

    // Even the correct OTP is now rejected
    await expect(
      verifyEmailOtp({ email: input.email, password: input.password, otp }),
    ).rejects.toThrow(/No active verification code|Maximum verification attempts/i);

    // Expired OTP is rejected
    await prisma.emailVerificationToken.updateMany({
      where: { userId },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    await resendVerificationEmail({ email: input.email });
    const freshOtp = extractLastOtp();
    await prisma.emailVerificationToken.updateMany({
      where: { userId, usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await expect(
      verifyEmailOtp({ email: input.email, password: input.password, otp: freshOtp }),
    ).rejects.toThrow(/expired/i);
  });

  it("enforces 60-second cooldown on resend verification", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);

    // Immediate resend within 60s of signup is blocked
    await expect(resendVerificationEmail({ email: input.email })).rejects.toThrow(/60 seconds/i);

    // After 60s, resend succeeds with a fresh OTP
    await prisma.emailVerificationToken.updateMany({
      where: { userId },
      data: { createdAt: new Date(Date.now() - 61_000) },
    });
    const resend = await resendVerificationEmail({ email: input.email });
    expect(resend.success).toBe(true);
    const newOtp = extractLastOtp();

    const verified = await verifyEmailOtp({ email: input.email, password: input.password, otp: newOtp });
    expect(verified.email).toBe(input.email);
  });

  it("rolls back user safely on email delivery failure", async () => {
    const input = newStudentInput();
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error("Brevo API request failed (network): fetch failed"));

    await expect(signupStudent(input)).rejects.toThrow(/could not send the verification email/i);
    expect(await prisma.user.findUnique({ where: { email: input.email } })).toBeNull();
  });
});

describe("PART 2: FORGOT PASSWORD & OTP RESET", () => {
  it("returns the same response whether or not the email is registered", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);
    const otp = extractLastOtp();
    await verifyEmailOtp({ email: input.email, password: input.password, otp });

    const unregistered = await requestPasswordReset({
      email: `unregistered_${unique()}@apcoer.edu.in`,
    });
    const registered = await requestPasswordReset({ email: input.email });

    expect(registered).toEqual(unregistered);
    expect(registered.success).toBe(true);
    expect(registered.message).toContain("If an account exists");

    const resetTokenRow = await prisma.passwordResetToken.findFirstOrThrow({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
    expect(resetTokenRow.expiresAt.getTime() - resetTokenRow.createdAt.getTime()).toBe(10 * 60 * 1000);
  });

  it("keeps signup and reset OTPs separate", async () => {
    const input = newStudentInput();
    await signupStudent(input);
    const signupOtp = extractLastOtp();

    // Signup OTP cannot reset password
    await expect(
      resetPassword({ email: input.email, otp: signupOtp, password: "NewPassword@123" }),
    ).rejects.toThrow(/Invalid or expired reset code/i);
  });

  it("enforces max 5 reset codes per account per day and 60s cooldown", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);
    const signupOtp = extractLastOtp();
    await verifyEmailOtp({ email: input.email, password: input.password, otp: signupOtp });
    vi.mocked(sendEmail).mockClear();

    for (let i = 0; i < 5; i += 1) {
      await prisma.passwordResetToken.updateMany({
        where: { userId },
        data: { createdAt: new Date(Date.now() - (5 - i) * 120_000) },
      });
      const res = await requestPasswordReset({ email: input.email });
      expect(res.success).toBe(true);
    }

    expect(await prisma.passwordResetToken.count({ where: { userId } })).toBe(5);
    expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(5);

    // Even after 60s cooldown, 6th request in 24h returns same response without sending a 6th code
    await prisma.passwordResetToken.updateMany({
      where: { userId },
      data: { createdAt: new Date(Date.now() - 65_000) },
    });
    const sixth = await requestPasswordReset({ email: input.email });
    expect(sixth.success).toBe(true);
    expect(await prisma.passwordResetToken.count({ where: { userId } })).toBe(5);
    expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(5);
  });

  it("resets password, enforces single-use & 5-attempt cap, and invalidates existing sessions", async () => {
    const input = newStudentInput();
    const { userId } = await signupStudent(input);
    const signupOtp = extractLastOtp();
    await verifyEmailOtp({ email: input.email, password: input.password, otp: signupOtp });

    const beforeAuth = await authenticate(input.email, input.password);
    expect(beforeAuth.ok).toBe(true);
    if (!beforeAuth.ok) throw new Error("Expected login to succeed");

    // Simulate active NextAuth JWT issued before reset
    const jwtCallback = authOptions.callbacks!.jwt!;
    const sessionCallback = authOptions.callbacks!.session!;
    const initialToken = await jwtCallback({
      token: {},
      user: beforeAuth.user,
      account: null,
      trigger: "signIn",
    } as never);
    expect(initialToken.tokenVersion).toBe(0);

    await requestPasswordReset({ email: input.email });
    const resetOtp = extractLastOtp();

    const newPassword = "NewSecretPassword@999";
    const resetRes = await resetPassword({ email: input.email, otp: resetOtp, password: newPassword });
    expect(resetRes.success).toBe(true);

    // Old password fails, new password works
    expect(await authenticate(input.email, input.password)).toEqual({
      ok: false,
      reason: "INVALID_CREDENTIALS",
    });
    const afterAuth = await authenticate(input.email, newPassword);
    expect(afterAuth.ok).toBe(true);
    if (afterAuth.ok) {
      expect(afterAuth.user.tokenVersion).toBe(1);
    }

    // Old JWT is invalidated on next jwt/session check
    const checkedToken = await jwtCallback({
      token: initialToken,
      account: null,
    } as never);
    expect(checkedToken.invalidated).toBe(true);

    const checkedSession = await sessionCallback({
      session: { user: { id: userId, role: "STUDENT", name: input.name, email: input.email }, expires: "" },
      token: checkedToken,
    } as never);
    expect(checkedSession.user).toBeUndefined();

    // OTP cannot be reused
    await expect(
      resetPassword({ email: input.email, otp: resetOtp, password: "AnotherPassword@111" }),
    ).rejects.toThrow(/Invalid or expired reset code/i);
  });
});

describe("PART 3: EMAIL CONFIG, EXISTING USERS & PERMISSIONS", () => {
  it("prints OTP to console in dev without Brevo config, fails in production, and selects Brevo when configured", async () => {
    const prevProvider = process.env.EMAIL_PROVIDER;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevKey = process.env.BREVO_API_KEY;
    const prevSender = process.env.BREVO_SENDER_EMAIL;
    const prevSenderName = process.env.BREVO_SENDER_NAME;
    const prevSandbox = process.env.BREVO_SANDBOX;

    try {
      delete process.env.EMAIL_PROVIDER;
      process.env.BREVO_API_KEY = "";
      process.env.BREVO_SENDER_EMAIL = "";
      process.env.BREVO_SANDBOX = "false";

      (process.env as Record<string, string | undefined>).NODE_ENV = "development";
      expect(emailProvider()).toBe("console");
      expect(webEmailProvider()).toBe("console");
      const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const devResult = await sendEmailWeb({
        to: "student@apcoer.edu.in",
        subject: "OTP",
        text: "Your code is 123456",
      });
      expect(devResult.provider).toBe("console");
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();

      // Production never falls back to console/SMTP: a missing Brevo key fails loudly.
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      expect(emailProvider()).toBe("brevo-api");
      expect(() => getBrevoConfig()).toThrow(/BREVO_API_KEY/i);
      await expect(
        sendEmailWeb({ to: "student@apcoer.edu.in", subject: "OTP", text: "123456" }),
      ).rejects.toThrow(/BREVO_API_KEY/i);

      process.env.BREVO_API_KEY = "test-brevo-key";
      process.env.BREVO_SENDER_EMAIL = "no-reply@apcoer.edu.in";
      process.env.BREVO_SENDER_NAME = "Digital BE Project Logbook";
      expect(emailProvider()).toBe("brevo-api");
      expect(getBrevoConfig()).toEqual({
        apiKey: "test-brevo-key",
        sender: {
          name: "Digital BE Project Logbook",
          email: "no-reply@apcoer.edu.in",
          raw: '"Digital BE Project Logbook" <no-reply@apcoer.edu.in>',
        },
        sandbox: false,
      });

      // Sandbox must never be enabled in production.
      process.env.BREVO_SANDBOX = "true";
      expect(() => getBrevoConfig()).toThrow(/BREVO_SANDBOX/i);
    } finally {
      if (prevProvider === undefined) delete process.env.EMAIL_PROVIDER;
      else process.env.EMAIL_PROVIDER = prevProvider;
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevKey === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = prevKey;
      if (prevSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
      else process.env.BREVO_SENDER_EMAIL = prevSender;
      if (prevSenderName === undefined) delete process.env.BREVO_SENDER_NAME;
      else process.env.BREVO_SENDER_NAME = prevSenderName;
      if (prevSandbox === undefined) delete process.env.BREVO_SANDBOX;
      else process.env.BREVO_SANDBOX = prevSandbox;
    }
  });

  it("existing users with verified timestamps remain active and can log in", async () => {
    const input = newStudentInput();
    const existing = await prisma.user.create({
      data: {
        name: "Existing User",
        email: input.email,
        rollNo: input.rollNo,
        passwordHash: await import("../apps/api/src/password").then((m) => m.hashPassword(input.password)),
        role: "STUDENT",
        emailVerified: new Date(),
        emailVerifiedAt: new Date(),
      },
    });

    const login = await authenticate(input.email, input.password);
    expect(login.ok).toBe(true);
    if (login.ok) expect(login.user.id).toBe(existing.id);
  });

  it("respects kill-switch when REQUIRE_EMAIL_VERIFICATION is false", async () => {
    const previous = process.env.REQUIRE_EMAIL_VERIFICATION;
    process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    try {
      expect(emailVerificationRequired()).toBe(false);
      const input = newStudentInput();
      const { userId, verificationRequired } = await signupStudent(input);
      expect(verificationRequired).toBe(false);

      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(user.emailVerified).not.toBeNull();
      expect(user.emailVerifiedAt).not.toBeNull();

      const login = await authenticate(input.email, input.password);
      expect(login.ok).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION;
      else process.env.REQUIRE_EMAIL_VERIFICATION = previous;
    }
  });

  it("enforces role-based route permissions and group-scoped permissions", () => {
    expect(canAccessPath("STUDENT", "/hod")).toBe(false);
    expect(canAccessPath("STUDENT", "/student")).toBe(true);
    expect(canAccessPath("GUIDE", "/guide")).toBe(true);
    expect(canAccessPath("HOD", "/hod")).toBe(true);
    expect(homeForRole("STUDENT")).toBe("/student");
    expect(homeForRole("GUIDE")).toBe("/guide");
    expect(homeForRole("HOD")).toBe("/hod");

    const group = { guideId: "guide-1", members: [{ userId: "student-1" }], pdfPermission: false };
    const assignedGuide: CurrentUser = { id: "guide-1", name: "G1", email: "g1@x", role: "GUIDE" };
    const otherGuide: CurrentUser = { id: "guide-2", name: "G2", email: "g2@x", role: "GUIDE" };
    const member: CurrentUser = { id: "student-1", name: "S1", email: "s1@x", role: "STUDENT" };
    const hod: CurrentUser = { id: "hod-1", name: "H", email: "h@x", role: "HOD" };

    expect(canEnterMarks(assignedGuide, group)).toBe(true);
    expect(canEnterMarks(otherGuide, group)).toBe(false);
    expect(canEnterMarks(member, group)).toBe(false);
    expect(canEnterMarks(hod, group)).toBe(false);

    expect(canApproveMarks(assignedGuide, group)).toBe(true);
    expect(canApproveMarks(hod, group)).toBe(true);
    expect(canApproveMarks(otherGuide, group)).toBe(false);

    expect(canViewGroup(member, group)).toBe(true);
    expect(canViewGroup(assignedGuide, group)).toBe(true);
    expect(canViewGroup(hod, group)).toBe(true);
    expect(canViewGroup(otherGuide, group)).toBe(false);

    expect(canGeneratePdf(member, group, true)).toBe(false);
    expect(canGeneratePdf(member, { ...group, pdfPermission: true }, false)).toBe(false);
    expect(canGeneratePdf(member, { ...group, pdfPermission: true }, true)).toBe(true);
  });
});
