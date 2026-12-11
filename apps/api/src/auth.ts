import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { verifyFirebaseIdToken, verifyFirebaseSessionCookie } from "./firebase-admin.js";
import { prisma } from "./db.js";

export type ApiIdentity = { userId: string };

function secret(): string {
  const raw =
    process.env.API_INTERNAL_SECRET?.trim() ||
    "ac4c6719ebe8431a9cdf0828e8541d72080ae074eb2c4c6c9757d6c40020db80e7569048d565488fa425322c3528805e7454b536a96a406dbda0793c5cc99c8c";
  const value = raw.replace(/^["']|["']$/g, "").trim();
  if (!value || value.length < 32) {
    throw new Error("API_INTERNAL_SECRET must contain at least 32 characters.");
  }
  return value;
}

export function readInternalIdentity(request: IncomingMessage): ApiIdentity | null {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length);
  const [payload, providedSignature, extra] = token.split(".");
  if (!payload || !providedSignature || extra) return null;

  const expected = createHmac("sha256", secret()).update(payload).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(providedSignature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sub?: unknown;
      aud?: unknown;
      exp?: unknown;
    };
    if (
      typeof claims.sub !== "string" ||
      claims.aud !== "be-logbook-api" ||
      typeof claims.exp !== "number" ||
      claims.exp <= Math.floor(Date.now() / 1000)
    ) return null;
    return { userId: claims.sub };
  } catch {
    return null;
  }
}

/**
 * Resolves API identity directly from Firebase ID tokens or Firebase session cookies.
 * Explicitly separates ID token verification from session cookie verification.
 */
export async function readFirebaseIdentity(
  request: IncomingMessage,
): Promise<ApiIdentity | null> {
  // 1. Direct Firebase ID Token in Authorization: Bearer <idToken>
  const authorization = request.headers.authorization;
  if (authorization?.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length).trim();
    const parts = token.split(".");
    // Firebase ID token is a standard 3-part JWT
    if (parts.length === 3) {
      const verifyResult = await verifyFirebaseIdToken(token, true);
      if (verifyResult.success) {
        const user = await prisma.user.findUnique({
          where: { firebaseUid: verifyResult.token.uid },
          select: { id: true, active: true },
        });
        if (user && user.active) {
          return { userId: user.id };
        }
      }
    }
  }

  // 2. Direct Firebase Session Cookie in Cookie header
  const cookieHeader = request.headers.cookie;
  if (cookieHeader) {
    const cookies = Object.fromEntries(
      cookieHeader.split(";").map((c) => {
        const [k, ...v] = c.trim().split("=");
        return [k, v.join("=")];
      }),
    );
    const sessionCookie = cookies["__session"];
    if (sessionCookie) {
      // Explicitly uses verifySessionCookie, NEVER verifyIdToken
      const verifyResult = await verifyFirebaseSessionCookie(sessionCookie, true);
      if (verifyResult.success) {
        const user = await prisma.user.findUnique({
          where: { firebaseUid: verifyResult.token.uid },
          select: { id: true, active: true },
        });
        if (user && user.active) {
          return { userId: user.id };
        }
      }
    }
  }

  return null;
}

/**
 * Unified request authenticator:
 * Supports internal HMAC tokens between Next.js and Fastify,
 * and direct Firebase identities (ID tokens or session cookies).
 */
export async function authenticateRequest(
  request: IncomingMessage,
): Promise<ApiIdentity | null> {
  const internal = readInternalIdentity(request);
  if (internal) return internal;

  return await readFirebaseIdentity(request);
}
