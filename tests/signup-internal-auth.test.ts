import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readInternalIdentity } from "../apps/api/src/auth";
import { backendSystemApi } from "@/lib/backend-api";
import { signupStudent } from "@/lib/services/auth";

/**
 * Regression tests for the staging "Authentication required" signup failure.
 *
 * Root cause chain (reproduced against a local API server):
 *   - POST /v1/auth/signup requires the server-to-server HMAC identity
 *     (sub="system"); a mismatched API_INTERNAL_SECRET (or a request sent
 *     to the wrong backend) makes readInternalIdentity() return null and
 *     the API responds 401 { error: "Authentication required." } BEFORE
 *     body parsing or any Prisma write.
 * Fixes covered here:
 *   - no hard-coded production backend URL fallback in the web tier;
 *   - the 401 now carries code INTERNAL_AUTH_FAILED;
 *   - the web tier surfaces a clear "temporarily unavailable" message for
 *     server-configuration failures instead of "Authentication required."
 */

const SECRET = "signup-test-secret-signup-test-secret-0123456789";
const ENV_KEYS = [
  "API_INTERNAL_SECRET",
  "API_BASE_URL",
  "API_SERVICE_URL",
  "NODE_ENV",
] as const;

let prevEnv: Record<string, string | undefined>;
let fetchMock: ReturnType<typeof vi.fn>;

function mintToken(secret: string, expOffsetSeconds = 60): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: "system", aud: "be-logbook-api", exp: Math.floor(Date.now() / 1000) + expOffsetSeconds }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function fakeRequest(token: string): never {
  return { headers: { authorization: `Bearer ${token}` } } as never;
}

beforeEach(() => {
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.API_INTERNAL_SECRET = SECRET;
  (process.env as Record<string, string | undefined>).NODE_ENV = "test";
  fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (prevEnv[key] === undefined) delete process.env[key];
    else process.env[key] = prevEnv[key];
  }
});

describe("internal HMAC gate on public auth endpoints", () => {
  it("accepts a correctly signed system token (public signup without a user session)", () => {
    expect(readInternalIdentity(fakeRequest(mintToken(SECRET)))).toEqual({ userId: "system" });
  });

  it("rejects a token signed with a different secret (staging secret mismatch -> 401)", () => {
    expect(readInternalIdentity(fakeRequest(mintToken("a-completely-different-secret-0123456789")))).toBeNull();
  });

  it("rejects an expired token", () => {
    expect(readInternalIdentity(fakeRequest(mintToken(SECRET, -3600)))).toBeNull();
  });

  it("rejects a missing/malformed token", () => {
    expect(readInternalIdentity({ headers: {} } as never)).toBeNull();
    expect(readInternalIdentity(fakeRequest("not-a-token"))).toBeNull();
  });
});

describe("web tier backend targeting", () => {
  it("production without API_SERVICE_URL/API_BASE_URL fails loudly instead of calling the hard-coded production backend", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.API_SERVICE_URL;
    delete process.env.API_BASE_URL;
    await expect(backendSystemApi("/v1/auth/signup", { method: "POST", body: "{}" })).rejects.toThrow(
      /API_BASE_URL is not configured/i,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces a clear unavailable message (not 'Authentication required.') when the API reports INTERNAL_AUTH_FAILED", async () => {
    process.env.API_BASE_URL = "http://127.0.0.1:4011";
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Authentication required.", code: "INTERNAL_AUTH_FAILED" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    const err = await signupStudent({
      name: "Test Student",
      email: "signup-test@apcoer.edu.in",
      rollNo: "STGTEST1",
      mobile: "9876543210",
      password: "Password@123",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("temporarily unavailable");
    expect((err as Error).message).not.toContain("Authentication required");
  });
});
