import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import * as firebaseAdminModule from "@/lib/firebase-admin";
import * as apiFirebaseAdminModule from "../apps/api/src/firebase-admin";
import { getFirebaseSessionUser } from "@/lib/session";
import { POST, DELETE } from "@/app/api/auth/firebase-session/route";
import {
  initSessionSync,
  syncFirebaseSession,
  clearFirebaseSession,
  resetSessionSyncForTesting,
} from "@/lib/firebase";
import { readFirebaseIdentity, authenticateRequest } from "../apps/api/src/auth";

const unique = () => Math.random().toString(36).slice(2, 10);
const createdUserIds: string[] = [];

beforeAll(async () => {
  await prisma.$connect();
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.groupMember.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await prisma.$disconnect();
});

describe("Firebase-only Session Infrastructure & Hardening (Phase 2)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetSessionSyncForTesting();
  });

  // Test 1: Valid ID token creates __session cookie
  it("Scenario 1: valid Firebase ID token creates HTTP-only __session cookie with 5-minute freshness", async () => {
    const id = unique();
    const email = `valid_${id}@apcoer.edu.in`;
    const mockUid = `fb_${id}`;

    const user = await prisma.user.create({
      data: {
        name: `Student ${id}`,
        email,
        passwordHash: "test_password_hash",
        role: "STUDENT",
        active: true,
        createdVia: "SELF_SIGNUP",
        firebaseUid: mockUid,
        emailVerified: new Date(),
        emailVerifiedAt: new Date(),
      },
    });
    createdUserIds.push(user.id);

    const mockSessionCookie = `session_cookie_value_${id}`;
    firebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: mockUid,
        email,
        email_verified: true,
        auth_time: Math.floor(Date.now() / 1000), // Fresh auth
      }),
      createSessionCookie: vi.fn().mockResolvedValue(mockSessionCookie),
    } as any);

    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ idToken: "mock-valid-id-token" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.sessionCookie).toBeUndefined();

    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain(`__session=${mockSessionCookie}`);
    expect(setCookie?.toLowerCase()).toContain("httponly");
    expect(setCookie?.toLowerCase()).toContain("samesite=lax");
    expect(setCookie?.toLowerCase()).toContain("path=/");
  });

  // Test 2: Stale ID token (auth_time > 5 minutes ago) is rejected
  it("Scenario 2: rejects stale Firebase ID token (auth_time > 5 minutes) with 401 STALE_AUTHENTICATION", async () => {
    const mockUid = `fb_stale_${unique()}`;
    const email = `stale_${unique()}@apcoer.edu.in`;

    firebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: mockUid,
        email,
        email_verified: true,
        auth_time: Math.floor(Date.now() / 1000) - 301, // 301 seconds ago (exceeds 5-minute freshness)
      }),
    } as any);

    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ idToken: "mock-stale-token" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(401);

    const data = await res.json();
    expect(data.code).toBe("STALE_AUTHENTICATION");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  // Test 3: Unverified staff identity attempting account linking is rejected
  it("Scenario 3: unverified Firebase account attempting to link to existing staff account is rejected with 403", async () => {
    const id = unique();
    const email = `hod_${id}@apcoer.edu.in`;
    const mockUid = `fb_attacker_${id}`;

    // Existing HOD in DB with null firebaseUid
    const hod = await prisma.user.create({
      data: {
        name: `HOD Staff ${id}`,
        email,
        passwordHash: "test_password_hash",
        role: "HOD",
        active: true,
        createdVia: "HOD_CREATED",
        firebaseUid: null,
      },
    });
    createdUserIds.push(hod.id);

    // Attacker provides unverified Firebase token with HOD email
    firebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: mockUid,
        email,
        email_verified: false, // Unverified
        auth_time: Math.floor(Date.now() / 1000),
      }),
    } as any);

    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ idToken: "attacker-unverified-token" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(403);

    const data = await res.json();
    expect(data.code).toBe("EMAIL_NOT_VERIFIED");

    // Verify HOD account was NOT hijacked / linked
    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: hod.id } });
    expect(unchanged.firebaseUid).toBeNull();
  });

  // Test 4: Verified staff identity links atomically
  it("Scenario 4: verified Firebase account links atomically to unlinked staff account", async () => {
    const id = unique();
    const email = `guide_verified_${id}@apcoer.edu.in`;
    const mockUid = `fb_guide_legit_${id}`;

    const guide = await prisma.user.create({
      data: {
        name: `Prof. Guide ${id}`,
        email,
        passwordHash: "test_password_hash",
        role: "GUIDE",
        active: true,
        createdVia: "HOD_CREATED",
        firebaseUid: null,
      },
    });
    createdUserIds.push(guide.id);

    firebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: mockUid,
        email,
        email_verified: true, // Legitimately verified
        auth_time: Math.floor(Date.now() / 1000),
      }),
      createSessionCookie: vi.fn().mockResolvedValue("mock-session-cookie"),
    } as any);

    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ idToken: "verified-guide-token" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);

    const linked = await prisma.user.findUniqueOrThrow({ where: { id: guide.id } });
    expect(linked.firebaseUid).toBe(mockUid);
    expect(linked.emailVerified).not.toBeNull();
  });

  // Test 5: CSRF spoofed Host with untrusted Origin is blocked
  it("Scenario 5: rejects spoofed Host header when Origin is untrusted with 403 CSRF_ERROR", async () => {
    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "evil-attacker.com", // Attacker attempts to match Host with their Origin
        origin: "https://evil-attacker.com",
      },
      body: JSON.stringify({ idToken: "any-token" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(403);

    const data = await res.json();
    expect(data.code).toBe("CSRF_ERROR");
  });

  // Test 6: Invalid Content-Type is rejected with 415
  it("Scenario 6: rejects POST request with missing or non-json Content-Type with 415", async () => {
    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
      body: "plain-text-body",
    });

    const res = await POST(req);
    expect(res.status).toBe(415);

    const data = await res.json();
    expect(data.code).toBe("INVALID_CONTENT_TYPE");
  });

  // Test 7: Supported legitimate roles (STUDENT, GUIDE, HOD) vs unsupported roles (REVIEWER)
  it("Scenario 7: resolves legitimate roles (STUDENT, GUIDE, HOD) and returns null for invalid role", async () => {
    const id = unique();
    const mockUid = `fb_invalid_role_${id}`;

    // Create user with invalid role "REVIEWER" (not in STUDENT | GUIDE | HOD)
    const user = await prisma.user.create({
      data: {
        name: `Reviewer User ${id}`,
        email: `reviewer_${id}@apcoer.edu.in`,
        passwordHash: "test_password_hash",
        role: "REVIEWER",
        active: true,
        createdVia: "SELF_SIGNUP",
        firebaseUid: mockUid,
        emailVerified: new Date(),
      },
    });
    createdUserIds.push(user.id);

    firebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifySessionCookie: vi.fn().mockResolvedValue({
        uid: mockUid,
        email: `reviewer_${id}@apcoer.edu.in`,
        email_verified: true,
      }),
    } as any);

    const resolvedUser = await getFirebaseSessionUser({
      cookieValue: `cookie-${id}`,
    });

    // Expect null because REVIEWER is not a recognized application role
    expect(resolvedUser).toBeNull();
  });

  // Test 8: Singleton session synchronization listener deduplication
  it("Scenario 8: initSessionSync guarantees singleton listener and prevents duplicate handlers", () => {
    const unsub1 = initSessionSync();
    const unsub2 = initSessionSync();

    // Must return the exact same unsubscribe handler instance
    expect(unsub1).toBe(unsub2);

    // Cleaning up frees the singleton
    unsub1();
  });

  // Test 9: Token refresh and cookie renewal
  it("Scenario 9: syncFirebaseSession deduplicates unchanged tokens and updates on token change", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    } as any);

    // First sync with token A
    const res1 = await syncFirebaseSession("token-A");
    expect(res1).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Redundant sync with exact same token A should not trigger another fetch
    const res2 = await syncFirebaseSession("token-A");
    expect(res2).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Token refresh produces token B: must trigger renewal fetch
    const res3 = await syncFirebaseSession("token-B");
    expect(res3).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  // Test 10: Fastify direct Firebase ID token verification
  it("Scenario 10: Fastify authenticateRequest validates direct Firebase ID token", async () => {
    const id = unique();
    const mockUid = `fb_fastify_id_${id}`;

    const user = await prisma.user.create({
      data: {
        name: `Fastify User ${id}`,
        email: `fastify_${id}@apcoer.edu.in`,
        passwordHash: "test_password_hash",
        role: "GUIDE",
        active: true,
        createdVia: "HOD_CREATED",
        firebaseUid: mockUid,
      },
    });
    createdUserIds.push(user.id);

    apiFirebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: mockUid,
        email: user.email,
        email_verified: true,
      }),
    } as any);

    // Mock incoming request with 3-segment Bearer token
    const mockReq = {
      headers: {
        authorization: "Bearer header.payload.signature",
      },
    } as any;

    const identity = await authenticateRequest(mockReq);
    expect(identity).not.toBeNull();
    expect(identity?.userId).toBe(user.id);
  });

  // Test 11: Fastify direct Firebase Session Cookie verification
  it("Scenario 11: Fastify authenticateRequest validates direct Firebase Session Cookie via verifySessionCookie", async () => {
    const id = unique();
    const mockUid = `fb_fastify_cookie_${id}`;

    const user = await prisma.user.create({
      data: {
        name: `Fastify Cookie User ${id}`,
        email: `cookie_fastify_${id}@apcoer.edu.in`,
        passwordHash: "test_password_hash",
        role: "STUDENT",
        active: true,
        createdVia: "SELF_SIGNUP",
        firebaseUid: mockUid,
        emailVerified: new Date(),
      },
    });
    createdUserIds.push(user.id);

    apiFirebaseAdminModule.setFirebaseAdminForTesting({} as any, {
      verifySessionCookie: vi.fn().mockResolvedValue({
        uid: mockUid,
        email: user.email,
        email_verified: true,
      }),
    } as any);

    // Mock incoming request with __session cookie
    const mockReq = {
      headers: {
        cookie: `some_pref=val; __session=firebase-session-cookie-val; other=123`,
      },
    } as any;

    const identity = await authenticateRequest(mockReq);
    expect(identity).not.toBeNull();
    expect(identity?.userId).toBe(user.id);
  });

  // Test 12: DELETE /api/auth/session clears session cookie
  it("Scenario 12: DELETE /api/auth/session clears session cookie with Max-Age=0", async () => {
    const req = new Request("http://localhost:3000/api/auth/session", {
      method: "DELETE",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
    });

    const res = await DELETE(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.success).toBe(true);

    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain("__session=");
    expect(setCookie).toContain("Max-Age=0");
  });
});
