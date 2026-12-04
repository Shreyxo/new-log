import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getNextAuthSecret, isAuthDisabled } from "@/lib/auth-env";
import { authOptions } from "@/lib/auth";
import {
  BackendApiError,
  backendSystemApi,
  getApiInternalSecret,
  getBackendBaseUrl,
} from "@/lib/backend-api";
import {
  getFirebaseApp,
  getFirebaseAuth,
  getFirebaseClientConfig,
  resetSessionSyncForTesting,
} from "@/lib/firebase";
import {
  getFirebaseAdmin as getWebFirebaseAdmin,
  getServiceAccountCredentials as getWebServiceAccountCredentials,
  normalizeFirebasePrivateKey as normalizeWebPrivateKey,
  setFirebaseAdminForTesting as setWebFirebaseAdminForTesting,
  verifyFirebaseIdToken as verifyWebFirebaseIdToken,
} from "@/lib/firebase-admin";
import {
  getFirebaseAdmin as getApiFirebaseAdmin,
  getServiceAccountCredentials as getApiServiceAccountCredentials,
  normalizeFirebasePrivateKey as normalizeApiPrivateKey,
  setFirebaseAdminForTesting as setApiFirebaseAdminForTesting,
  verifyFirebaseIdToken as verifyApiFirebaseIdToken,
} from "../apps/api/src/firebase-admin";
import { getCurrentUser } from "@/lib/permissions";
import { getDatabaseUrl, getPrismaClient } from "@/lib/prisma";
import { rateLimit, resetRateLimits } from "@/lib/rate-limit";
import { middleware } from "@/middleware";
import {
  assertSafeMigrationTarget,
  runMigrateDeploy,
} from "../scripts/migrate-deploy.js";
import { DELETE as deleteFirebaseSession } from "@/app/api/auth/firebase-session/route";

const originalEnv = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(originalEnv)) {
    process.env[key] = value;
  }
}

describe("Deployment & Authentication Security Remediation", () => {
  beforeEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
    resetRateLimits();
    resetSessionSyncForTesting();
    setWebFirebaseAdminForTesting(null, null);
    setApiFirebaseAdminForTesting(null, null);
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
    resetSessionSyncForTesting();
    setWebFirebaseAdminForTesting(null, null);
    setApiFirebaseAdminForTesting(null, null);
  });

  it("throws a clear error when DATABASE_URL is missing and never falls back to production", () => {
    delete process.env.DATABASE_URL;
    expect(() => getDatabaseUrl()).toThrow(/Missing DATABASE_URL/i);
    expect(() => getPrismaClient()).toThrow(/Missing DATABASE_URL/i);
  });

  it("throws API_NOT_CONFIGURED when backend URL is missing and never falls back to production Render", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.API_BASE_URL;
    delete process.env.API_SERVICE_URL;
    delete process.env.NEXT_PUBLIC_API_URL;
    process.env.API_INTERNAL_SECRET = "a".repeat(64);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    expect(() => getBackendBaseUrl()).toThrowError(BackendApiError);
    expect(() => getBackendBaseUrl()).toThrow(/Missing backend API URL/i);

    await expect(backendSystemApi("/v1/auth/login", { method: "POST", body: "{}" })).rejects.toThrow(
      /Missing backend API URL/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("throws API_NOT_CONFIGURED when API_INTERNAL_SECRET is missing or too short", () => {
    delete process.env.API_INTERNAL_SECRET;
    expect(() => getApiInternalSecret()).toThrowError(BackendApiError);
    expect(() => getApiInternalSecret()).toThrow(/API_INTERNAL_SECRET/i);

    process.env.API_INTERNAL_SECRET = "too-short";
    expect(() => getApiInternalSecret()).toThrow(/shorter than 32 characters/i);
  });

  it("requires NEXTAUTH_SECRET in production and preserves dev fallback in development", async () => {
    delete process.env.NEXTAUTH_SECRET;

    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    expect(getNextAuthSecret()).toBe("dev-only-nextauth-secret-not-for-production");

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(() => getNextAuthSecret()).toThrow(/Missing NEXTAUTH_SECRET/i);
    expect(() => authOptions.secret).toThrow(/Missing NEXTAUTH_SECRET/i);

    const req = new NextRequest("http://localhost:3000/student");
    await expect(middleware(req)).rejects.toThrow(/Missing NEXTAUTH_SECRET/i);
  });

  it("blocks DISABLE_AUTH=true under production in both middleware and permissions", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.DISABLE_AUTH = "true";
    process.env.NEXTAUTH_SECRET = "prod-secret-value-at-least-32-chars";

    expect(isAuthDisabled()).toBe(false);

    const req = new NextRequest("http://localhost:3000/hod/users");
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");

    const user = await getCurrentUser();
    expect(user).toBeNull();
  });

  it("allows DISABLE_AUTH=true only under non-production development", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    process.env.DISABLE_AUTH = "true";

    expect(isAuthDisabled()).toBe(true);

    const req = new NextRequest("http://localhost:3000/hod/users");
    const res = await middleware(req);
    expect(res.status).toBe(200);

    const user = await getCurrentUser();
    expect(user?.role).toBe("HOD");
  });

  it("rejects Firebase project ID mismatches in both web and api Admin SDK helpers", async () => {
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "be-log-8f474";
    process.env.FIREBASE_PROJECT_ID = "wrong-staging-project";
    process.env.FIREBASE_CLIENT_EMAIL = "firebase-adminsdk@wrong-staging-project.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n";

    expect(() => getWebServiceAccountCredentials()).toThrow(/mismatch/i);
    expect(() => getApiServiceAccountCredentials()).toThrow(/mismatch/i);

    const webRes = await verifyWebFirebaseIdToken("header.payload.sig");
    expect(webRes.success).toBe(false);
    if (!webRes.success) expect(webRes.code).toBe("CONFIG_ERROR");

    const apiRes = await verifyApiFirebaseIdToken("header.payload.sig");
    expect(apiRes.success).toBe(false);
    if (!apiRes.success) expect(apiRes.code).toBe("CONFIG_ERROR");

    // Also reject when service account email domain mismatches FIREBASE_PROJECT_ID
    process.env.FIREBASE_PROJECT_ID = "be-log-8f474";
    expect(() => getWebServiceAccountCredentials()).toThrow(/service account domain/i);
    expect(() => getApiServiceAccountCredentials()).toThrow(/service account domain/i);

    // Also reject when FIREBASE_SERVICE_ACCOUNT_KEY JSON project_id mismatches FIREBASE_PROJECT_ID
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify({
      project_id: "other-project",
      client_email: "firebase-adminsdk@other-project.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n",
    });
    expect(() => getWebServiceAccountCredentials()).toThrow(/does not match service account project_id/i);
    expect(() => getApiServiceAccountCredentials()).toThrow(/does not match service account project_id/i);
  });

  it("requires all six NEXT_PUBLIC_FIREBASE_* client variables and never falls back to production", () => {
    const clientKeys = [
      "NEXT_PUBLIC_FIREBASE_API_KEY",
      "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
      "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
      "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
      "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
      "NEXT_PUBLIC_FIREBASE_APP_ID",
    ] as const;

    for (const k of clientKeys) {
      delete process.env[k];
    }

    expect(() => getFirebaseClientConfig()).toThrow(/Missing required Firebase client environment variable/i);
    expect(() => getFirebaseApp()).toThrow(/Missing required Firebase client environment variable/i);
    expect(() => getFirebaseAuth()).toThrow(/Missing required Firebase client environment variable/i);

    // Partial configuration (missing just APP_ID) must still fail fast
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY = "staging-key";
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = "be-log-staging.firebaseapp.com";
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "be-log-staging";
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "be-log-staging.firebasestorage.app";
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID = "123456789";

    expect(() => getFirebaseClientConfig()).toThrow(/NEXT_PUBLIC_FIREBASE_APP_ID/);
  });

  it("requires FIREBASE_PROJECT_ID and valid Firebase Admin credentials on the server", async () => {
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    process.env.FIREBASE_CLIENT_EMAIL = "firebase-adminsdk@be-log-staging.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n";

    expect(() => getWebServiceAccountCredentials()).toThrow(/FIREBASE_PROJECT_ID is required/i);
    expect(() => getApiServiceAccountCredentials()).toThrow(/FIREBASE_PROJECT_ID is required/i);

    const missingProjectIdTokenRes = await verifyWebFirebaseIdToken("header.payload.sig");
    expect(missingProjectIdTokenRes.success).toBe(false);
    if (!missingProjectIdTokenRes.success) {
      expect(missingProjectIdTokenRes.code).toBe("CONFIG_ERROR");
      expect(missingProjectIdTokenRes.message).toMatch(/FIREBASE_PROJECT_ID is required/i);
    }

    // Missing credentials when FIREBASE_PROJECT_ID is set must also fail fast
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "be-log-staging";
    process.env.FIREBASE_PROJECT_ID = "be-log-staging";
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;

    await expect(getWebFirebaseAdmin()).rejects.toThrow(/Firebase Admin is not configured/i);
    expect(() => getApiFirebaseAdmin()).toThrow(/Firebase Admin is not configured/i);
  });

  it("isolates staging Firebase client and admin configuration from production", () => {
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY = "staging-api-key";
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = "be-log-staging.firebaseapp.com";
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "be-log-staging";
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "be-log-staging.firebasestorage.app";
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID = "999888777";
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID = "1:999888777:web:stagingapp";

    process.env.FIREBASE_PROJECT_ID = "be-log-staging";
    process.env.FIREBASE_CLIENT_EMAIL = "firebase-adminsdk@be-log-staging.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nSTAGING\n-----END PRIVATE KEY-----\n";

    const clientCfg = getFirebaseClientConfig();
    expect(clientCfg.projectId).toBe("be-log-staging");
    expect(clientCfg.authDomain).toBe("be-log-staging.firebaseapp.com");

    const webCreds = getWebServiceAccountCredentials();
    const apiCreds = getApiServiceAccountCredentials();
    expect(webCreds?.projectId).toBe("be-log-staging");
    expect(apiCreds?.projectId).toBe("be-log-staging");
  });

  it("normalizes Windows CRLF and escaped newlines in Firebase private keys", () => {
    const crlfQuoted = '"-----BEGIN PRIVATE KEY-----\\r\\nLINE1\\r\\nLINE2\\n-----END PRIVATE KEY-----\\n"';
    const rawCrlf = "-----BEGIN PRIVATE KEY-----\r\nLINE1\r\nLINE2\r\n-----END PRIVATE KEY-----\r\n";

    expect(normalizeWebPrivateKey(crlfQuoted)).toBe(
      "-----BEGIN PRIVATE KEY-----\nLINE1\nLINE2\n-----END PRIVATE KEY-----",
    );
    expect(normalizeApiPrivateKey(rawCrlf)).toBe(
      "-----BEGIN PRIVATE KEY-----\nLINE1\nLINE2\n-----END PRIVATE KEY-----",
    );

    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = "be-log-8f474";
    process.env.FIREBASE_PROJECT_ID = "be-log-8f474";
    process.env.FIREBASE_CLIENT_EMAIL = "firebase-adminsdk@be-log-8f474.iam.gserviceaccount.com";
    process.env.FIREBASE_PRIVATE_KEY = crlfQuoted;

    const webCreds = getWebServiceAccountCredentials();
    const apiCreds = getApiServiceAccountCredentials();
    expect(webCreds?.privateKey).not.toContain("\r");
    expect(webCreds?.privateKey).toContain("\nLINE1\nLINE2\n");
    expect(apiCreds?.privateKey).toBe(webCreds?.privateKey);
  });

  it("fails closed on sensitive auth rate limits in production when Upstash is unavailable", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.VERCEL_ENV;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    const missingRes = await rateLimit("login:test@apcoer.edu.in", 15, 60_000, { sensitive: true });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.unavailable).toBe(true);

    // When Upstash is configured but returns HTTP 500, sensitive auth endpoints still fail closed
    process.env.UPSTASH_REDIS_REST_URL = "https://example-upstash.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "token";
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: false, status: 500 } as Response);

    const errRes = await rateLimit("login:test@apcoer.edu.in", 15, 60_000, { sensitive: true });
    expect(errRes.ok).toBe(false);
    expect(errRes.unavailable).toBe(true);
  });

  it("rejects staging migrations targeting production DB and fails non-zero on genuine migration errors", async () => {
    const prodDb = "postgresql://postgres.prodref:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres";
    const stagingDb = "postgresql://postgres.stageref:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres";

    // Reject staging migration pointing to production DB
    expect(() =>
      assertSafeMigrationTarget(
        {
          DEPLOY_ENV: "staging",
          DATABASE_URL: prodDb,
          PRODUCTION_DATABASE_URL: prodDb,
          STAGING_SUPABASE_REF: "stageref",
        },
        [],
      ),
    ).toThrow(/matches the production database/i);

    // Reject staging migration without explicit staging target guard
    expect(() =>
      assertSafeMigrationTarget({ DEPLOY_ENV: "staging", DATABASE_URL: stagingDb }, []),
    ).toThrow(/explicit target guard/i);

    // Accept valid staging migration with matching ref
    const okTarget = assertSafeMigrationTarget(
      {
        DEPLOY_ENV: "staging",
        DATABASE_URL: stagingDb,
        DIRECT_URL: "postgresql://postgres.stageref:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
        STAGING_SUPABASE_REF: "stageref",
        PRODUCTION_SUPABASE_REF: "prodref",
      },
      ["--staging"],
    );
    expect(okTarget.isStaging).toBe(true);

    // Genuine migration failure must reject (and CLI exits non-zero)
    await expect(
      runMigrateDeploy({
        env: { DATABASE_URL: stagingDb, STAGING_SUPABASE_REF: "stageref" },
        argv: ["--staging"],
        clearLockFn: async () => {},
        execFn: () => {
          throw new Error("P3009 migration failed");
        },
      }),
    ).rejects.toThrow(/P3009 migration failed/);
  });

  it("isolates trusted origins between staging and production and preserves dev origins only in development", async () => {
    const checkOrigin = async (origin?: string) => {
      const headers = new Headers();
      if (origin !== undefined) {
        headers.set("origin", origin);
      }
      return deleteFirebaseSession(
        new Request("https://session.local/api/auth/firebase-session", {
          method: "DELETE",
          headers,
        }),
      );
    };

    // 1. Staging accepts its own configured domains (including HTTPS-normalized VERCEL_URL)
    //    and rejects production domains even if VERCEL_PROJECT_PRODUCTION_URL is injected by Vercel
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    process.env.NEXTAUTH_URL = "https://be-logbook-staging.vercel.app";
    process.env.ALLOWED_ORIGINS = "https://staging-alias.vercel.app";
    process.env.VERCEL_URL = "http://be-logbook-git-staging.vercel.app";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "be-logbook.vercel.app";

    expect((await checkOrigin("https://be-logbook-staging.vercel.app")).status).toBe(200);
    expect((await checkOrigin("https://staging-alias.vercel.app")).status).toBe(200);
    expect((await checkOrigin("https://be-logbook-git-staging.vercel.app")).status).toBe(200);
    expect((await checkOrigin("http://be-logbook-git-staging.vercel.app")).status).toBe(403);
    expect((await checkOrigin("https://be-logbook.vercel.app")).status).toBe(403);
    expect((await checkOrigin("https://be-log-8f474.firebaseapp.com")).status).toBe(403);
    expect((await checkOrigin("https://be-log-8f474.web.app")).status).toBe(403);
    expect((await checkOrigin("http://localhost:3000")).status).toBe(403);

    // 2. Production accepts only its explicitly configured production domain and rejects staging/untrusted/malformed origins
    process.env.VERCEL_ENV = "production";
    process.env.NEXTAUTH_URL = "https://be-logbook.vercel.app";
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.VERCEL_URL;

    expect((await checkOrigin("https://be-logbook.vercel.app")).status).toBe(200);
    expect((await checkOrigin("https://be-logbook-staging.vercel.app")).status).toBe(403);
    expect((await checkOrigin("https://evil.example.com")).status).toBe(403);
    expect((await checkOrigin("null")).status).toBe(403);
    expect((await checkOrigin("javascript:alert(1)")).status).toBe(403);
    expect((await checkOrigin("not a url")).status).toBe(403);
    expect((await checkOrigin(undefined)).status).toBe(403);

    // 3. Development preserves localhost origins only when NODE_ENV === "development"
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    delete process.env.NEXTAUTH_URL;
    expect((await checkOrigin("http://localhost:3000")).status).toBe(200);
    expect((await checkOrigin("http://127.0.0.1:3000")).status).toBe(200);
    expect((await checkOrigin("https://be-logbook.vercel.app")).status).toBe(403);
  });
});
