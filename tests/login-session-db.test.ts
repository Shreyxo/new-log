import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique } },
}));

vi.mock("@/lib/services/auth", () => ({
  authenticate: vi.fn(async () => ({ ok: true, user: { id: "u1", name: "Demo", email: "demo@example.com", role: "STUDENT", tokenVersion: 0 } })),
}));

import { authOptions, __resetJwtValidationCacheForTests } from "@/lib/auth";

/**
 * Regression tests for the login-after-OTP-verification failure.
 *
 * Chain: API verifies the OTP and marks the user verified in the staging
 * DB; NextAuth authorize() succeeds via the API; then the jwt callback
 * re-validates tokenVersion against the WEB tier's Prisma database on
 * every refresh (lib/auth.ts). When the web tier silently used a
 * hard-coded fallback connection string for a DIFFERENT project, the
 * lookup returned null and the brand-new session was invalidated
 * immediately — login appeared to fail after successful verification.
 * The hard-coded fallbacks are removed (asserted below); these tests pin
 * the jwt-callback contract: missing user in the configured DB
 * invalidates, DB errors fail open (already-authenticated session kept),
 * and a matching active user keeps the session.
 */

beforeEach(() => {
  findUnique.mockReset();
  __resetJwtValidationCacheForTests();
});

describe("NextAuth jwt callback database revalidation", () => {
  const jwtCallback = authOptions.callbacks!.jwt!;

  it("stamps identity on initial sign-in without a DB lookup", async () => {
    const token = await jwtCallback({
      token: {},
      user: { id: "u1", name: "Demo", email: "demo@example.com", role: "STUDENT", tokenVersion: 0 } as never,
      account: null,
      trigger: "signIn",
    } as never);
    expect(token.id).toBe("u1");
    expect(token.role).toBe("STUDENT");
    expect(token.invalidated).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("keeps the session when the configured DB has the active user at the same tokenVersion", async () => {
    findUnique.mockResolvedValue({ tokenVersion: 0, active: true });
    const token = await jwtCallback({
      token: { id: "u1", role: "STUDENT", tokenVersion: 0 },
      account: null,
    } as never);
    expect(token.invalidated).toBeFalsy();
    expect(token.id).toBe("u1");
  });

  it("invalidates when the configured DB has no such user (correct-DB semantics)", async () => {
    findUnique.mockResolvedValue(null);
    const token = await jwtCallback({
      token: { id: "u1", role: "STUDENT", tokenVersion: 0 },
      account: null,
    } as never);
    expect(token.invalidated).toBe(true);
    expect(token.id).toBeUndefined();
  });

  it("caches the DB verdict for 15s: repeated refreshes query once, then revalidate after TTL", async () => {
    findUnique.mockResolvedValue({ tokenVersion: 0, active: true });
    const jwtCallback = authOptions.callbacks!.jwt!;
    const refresh = () =>
      jwtCallback({ token: { id: "u1", role: "STUDENT", tokenVersion: 0 }, account: null } as never);

    const baseNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(baseNow);
    try {
      await refresh();
      await refresh();
      await refresh();
      expect(findUnique).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(baseNow + 16_000);
      await refresh();
      expect(findUnique).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("does NOT invalidate when the DB lookup errors (fail-open on infrastructure errors)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    findUnique.mockRejectedValue(new Error("DATABASE_URL is not configured"));
    const token = await jwtCallback({
      token: { id: "u1", role: "STUDENT", tokenVersion: 0 },
      account: null,
    } as never);
    expect(token.invalidated).toBeFalsy();
    expect(token.id).toBe("u1");
    spy.mockRestore();
  });
});

describe("no hard-coded database fallback connection strings", () => {
  it("web prisma client has no fallback URL or embedded credential", () => {
    const src = readFileSync(path.join(process.cwd(), "apps/web/lib/prisma.ts"), "utf8");
    expect(src).not.toContain("defaultDbUrl");
    expect(src).not.toContain("zhlsxqbdrdctiwdaeuuq");
    expect(src).not.toContain("Shreyas");
  });

  it("api db client has no fallback URL or embedded credential", () => {
    const src = readFileSync(path.join(process.cwd(), "apps/api/src/db.ts"), "utf8");
    expect(src).not.toContain("defaultDbUrl");
    expect(src).not.toContain("zhlsxqbdrdctiwdaeuuq");
    expect(src).not.toContain("Shreyas");
  });
});
