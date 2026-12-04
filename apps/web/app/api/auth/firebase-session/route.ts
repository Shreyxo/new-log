import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  verifyFirebaseIdToken,
  createFirebaseSessionCookie,
} from "@/lib/firebase-admin";
import { emailVerificationRequired } from "@/lib/services/auth";

export const runtime = "nodejs";

const SESSION_DURATION_MS = 5 * 24 * 60 * 60 * 1000; // 5 days in ms
const SESSION_MAX_AGE_SEC = 5 * 24 * 60 * 60; // 5 days in seconds
const MAX_AUTH_AGE_SEC = 5 * 60; // 5 minutes freshness window

const sessionSchema = z.object({
  idToken: z.string().trim().min(1, "Missing ID token"),
});

/**
 * Normalizes a configured origin string into a lowercase HTTP(S) origin.
 * Rejects wildcards, whitespace, malformed URLs, and non-HTTP(S) schemes.
 */
function normalizeConfiguredOrigin(
  raw: string | undefined,
  options: { allowBareHost?: boolean; forceHttps?: boolean } = {},
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.includes("*") || /\s/.test(trimmed)) {
    return null;
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (!hasScheme && !options.allowBareHost) {
    return null;
  }

  try {
    const candidate = hasScheme ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (options.forceHttps && parsed.protocol === "http:") {
      parsed.protocol = "https:";
    }
    if (!parsed.origin || parsed.origin === "null") {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Returns the set of explicitly trusted origins for the active environment.
 * Never trusts arbitrary Host headers or hardcodes production origins.
 */
function getTrustedOrigins(): Set<string> {
  const trusted = new Set<string>();

  const nextAuthOrigin = normalizeConfiguredOrigin(process.env.NEXTAUTH_URL);
  if (nextAuthOrigin) {
    trusted.add(nextAuthOrigin);
  }

  const vercelOrigin = normalizeConfiguredOrigin(process.env.VERCEL_URL, {
    allowBareHost: true,
    forceHttps: true,
  });
  if (vercelOrigin) {
    trusted.add(vercelOrigin);
  }

  if (process.env.ALLOWED_ORIGINS) {
    for (const rawOrigin of process.env.ALLOWED_ORIGINS.split(",")) {
      const normalized = normalizeConfiguredOrigin(rawOrigin);
      if (normalized) {
        trusted.add(normalized);
      }
    }
  }

  if (process.env.NODE_ENV === "development") {
    trusted.add("http://localhost:3000");
    trusted.add("http://127.0.0.1:3000");
    trusted.add("http://localhost:4000");
    trusted.add("http://127.0.0.1:4000");
  }

  return trusted;
}

function parseRequestHeaderOrigin(rawHeader: string): string | null {
  return normalizeConfiguredOrigin(rawHeader);
}

function isOriginAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");
  const trustedOrigins = getTrustedOrigins();

  if (origin !== null) {
    const parsedOrigin = parseRequestHeaderOrigin(origin);
    return parsedOrigin !== null && trustedOrigins.has(parsedOrigin);
  }

  if (referer !== null) {
    const parsedReferer = parseRequestHeaderOrigin(referer);
    return parsedReferer !== null && trustedOrigins.has(parsedReferer);
  }

  if (process.env.NODE_ENV === "production") {
    return false;
  }

  return true;
}

export async function POST(req: Request) {
  // 1. CSRF / Origin Validation
  if (!isOriginAllowed(req)) {
    return NextResponse.json(
      { error: "Forbidden - Invalid request origin", code: "CSRF_ERROR" },
      { status: 403 },
    );
  }

  // 2. Content-Type Check
  const contentType = req.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return NextResponse.json(
      { error: "Invalid Content-Type, expected application/json", code: "INVALID_CONTENT_TYPE" },
      { status: 415 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body", code: "INVALID_INPUT" },
      { status: 400 },
    );
  }

  const parseResult = sessionSchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      { error: parseResult.error.issues[0]?.message ?? "Invalid input", code: "INVALID_INPUT" },
      { status: 400 },
    );
  }

  const { idToken } = parseResult.data;

  // 3. Verify Firebase ID Token cryptographically
  const verifyResult = await verifyFirebaseIdToken(idToken, true);
  if (!verifyResult.success) {
    const status = verifyResult.code === "CONFIG_ERROR" ? 500 : 401;
    return NextResponse.json(
      { error: verifyResult.message, code: verifyResult.code },
      { status },
    );
  }

  const { uid, email, emailVerified, raw } = verifyResult.token;
  const normalizedEmail = email.toLowerCase();

  // 4. Session freshness check: auth_time must be within 5 minutes
  const authTime = raw.auth_time;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!authTime || nowSeconds - authTime > MAX_AUTH_AGE_SEC) {
    return NextResponse.json(
      { error: "Authentication is stale. Please sign in again.", code: "STALE_AUTHENTICATION" },
      { status: 401 },
    );
  }

  // 5. PostgreSQL User Profile & Staff Email-Verification Validation
  let user = await prisma.user.findUnique({
    where: { firebaseUid: uid },
  });

  if (!user) {
    const userByEmail = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (userByEmail) {
      // Security: ensure existing account is not already bound to a different Firebase UID
      if (userByEmail.firebaseUid && userByEmail.firebaseUid !== uid) {
        return NextResponse.json(
          { error: "Authentication identity mismatch", code: "INVALID_CREDENTIALS" },
          { status: 401 },
        );
      }

      // CRITICAL: Prevent unverified Firebase accounts from claiming ANY existing account,
      // especially GUIDE or HOD staff accounts. Never bypass email verification for account linking!
      if (!emailVerified) {
        return NextResponse.json(
          { error: "Email verification required before linking account.", code: "EMAIL_NOT_VERIFIED" },
          { status: 403 },
        );
      }

      // Atomic account linking: ensure newly linked identity cannot overwrite an existing firebaseUid
      const now = new Date();
      const updated = await prisma.user.updateMany({
        where: { id: userByEmail.id, firebaseUid: null },
        data: {
          firebaseUid: uid,
          ...(!userByEmail.emailVerified ? { emailVerified: now, emailVerifiedAt: now } : {}),
        },
      });

      if (updated.count === 0) {
        // Concurrently updated, verify it belongs to this UID
        const refreshed = await prisma.user.findUnique({ where: { id: userByEmail.id } });
        if (!refreshed || refreshed.firebaseUid !== uid) {
          return NextResponse.json(
            { error: "Account linking conflict.", code: "INVALID_CREDENTIALS" },
            { status: 401 },
          );
        }
      }

      user = await prisma.user.findUnique({ where: { id: userByEmail.id } });
    }
  }

  if (user) {
    if (!user.active) {
      return NextResponse.json(
        { error: "Account is inactive. Please contact support.", code: "ACCOUNT_INACTIVE" },
        { status: 403 },
      );
    }

    // Do NOT bypass email verification merely because user is GUIDE or HOD
    if (emailVerificationRequired()) {
      const isDbVerified = Boolean(user.emailVerified || user.emailVerifiedAt);
      if (!isDbVerified && !emailVerified) {
        return NextResponse.json(
          { error: "Email verification required before establishing a session.", code: "EMAIL_NOT_VERIFIED" },
          { status: 403 },
        );
      }
    }
  } else {
    // If not in database yet, enforce email verification before session cookie creation
    if (emailVerificationRequired() && !emailVerified) {
      return NextResponse.json(
        { error: "Email verification required before establishing a session.", code: "EMAIL_NOT_VERIFIED" },
        { status: 403 },
      );
    }
  }

  // 6. Create Firebase Session Cookie
  const cookieResult = await createFirebaseSessionCookie(idToken, SESSION_DURATION_MS);
  if (!cookieResult.success) {
    const status = cookieResult.code === "CONFIG_ERROR" ? 500 : 401;
    return NextResponse.json(
      { error: cookieResult.message, code: cookieResult.code },
      { status },
    );
  }

  // 7. Set HTTP-only Cookie and return success without exposing token
  const response = NextResponse.json({ success: true }, { status: 200 });
  response.cookies.set("__session", cookieResult.sessionCookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });

  return response;
}

export async function DELETE(req: Request) {
  if (!isOriginAllowed(req)) {
    return NextResponse.json(
      { error: "Forbidden - Invalid request origin", code: "CSRF_ERROR" },
      { status: 403 },
    );
  }

  const response = NextResponse.json({ success: true }, { status: 200 });
  response.cookies.set("__session", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
