import "server-only";

import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { isFirebaseAdminConfigured, verifyFirebaseSessionCookie } from "@/lib/firebase-admin";
import { isRole } from "@/lib/roles";
import { emailVerificationRequired } from "@/lib/services/auth";
import type { CurrentUser } from "@/lib/permissions";

export type SessionResolutionOptions = {
  cookieValue?: string;
  checkRevoked?: boolean;
};

/**
 * Resolves the authenticated user from the Firebase __session HTTP-only cookie.
 * Verifies cryptographic signature with Firebase Admin and validates PostgreSQL profile.
 */
export async function getFirebaseSessionUser(
  options?: SessionResolutionOptions,
): Promise<CurrentUser | null> {
  if (!isFirebaseAdminConfigured()) {
    return null;
  }

  let sessionCookie = options?.cookieValue;

  if (!sessionCookie) {
    try {
      const cookieStore = cookies();
      sessionCookie = cookieStore.get("__session")?.value;
    } catch {
      // In non-request environments or if cookies() fails
      return null;
    }
  }

  if (!sessionCookie) {
    return null;
  }

  try {
    const checkRevoked = options?.checkRevoked ?? true;
    const verifyResult = await verifyFirebaseSessionCookie(sessionCookie, checkRevoked);

    if (!verifyResult.success) {
      return null;
    }

    const { uid, emailVerified } = verifyResult.token;

    // Authoritative user profile lookup in PostgreSQL
    const user = await prisma.user.findUnique({
      where: { firebaseUid: uid },
    });

    if (!user) {
      return null;
    }

    // Account must be active
    if (!user.active) {
      return null;
    }

    // Role must be recognized (STUDENT | GUIDE | HOD)
    if (!isRole(user.role)) {
      return null;
    }

    // Email verification check:
    // Do NOT bypass email verification merely because user is GUIDE or HOD.
    if (emailVerificationRequired()) {
      const isDbVerified = Boolean(user.emailVerified || user.emailVerifiedAt);
      if (!isDbVerified && !emailVerified) {
        return null;
      }
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    };
  } catch (err) {
    console.warn("[SESSION] getFirebaseSessionUser error:", err);
    return null;
  }
}
