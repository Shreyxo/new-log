import "server-only";

import type { App } from "firebase-admin/app";
import type { Auth, DecodedIdToken, UserRecord } from "firebase-admin/auth";

let firebaseAdminApp: App | null = null;
let firebaseAdminAuth: Auth | null = null;

function getServiceAccountCredentials() {
  // Option 1: Direct JSON service account key via environment variable
  const jsonKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (jsonKey) {
    try {
      const parsed = JSON.parse(jsonKey);
      return {
        projectId: parsed.project_id || parsed.projectId,
        clientEmail: parsed.client_email || parsed.clientEmail,
        privateKey: (parsed.private_key || parsed.privateKey || "").replace(/\\n/g, "\n"),
      };
    } catch (err) {
      console.error("[FIREBASE-ADMIN-WEB] Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY JSON:", err);
    }
  }

  // Option 2: Individual environment variables
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ||
    "be-log-8f474";

  if (clientEmail && rawPrivateKey) {
    const privateKey = rawPrivateKey.replace(/^["']|["']$/g, "").replace(/\\n/g, "\n");
    return {
      projectId,
      clientEmail,
      privateKey,
    };
  }

  return null;
}

export function isFirebaseAdminConfigured(): boolean {
  if (firebaseAdminAuth) return true;
  return getServiceAccountCredentials() !== null;
}

export function setFirebaseAdminForTesting(mockApp: App | null, mockAuth: Auth | null): void {
  firebaseAdminApp = mockApp;
  firebaseAdminAuth = mockAuth;
}

export async function getFirebaseAdmin(): Promise<{ app: App; auth: Auth }> {
  if (firebaseAdminApp && firebaseAdminAuth) {
    return { app: firebaseAdminApp, auth: firebaseAdminAuth };
  }

  const creds = getServiceAccountCredentials();
  if (!creds) {
    throw new Error(
      "Firebase Admin is not configured. Please set FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_KEY).",
    );
  }

  const { initializeApp, getApps, cert } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");

  const existingApps = getApps();
  if (existingApps.length > 0 && existingApps[0]) {
    firebaseAdminApp = existingApps[0];
    firebaseAdminAuth = getAuth(firebaseAdminApp);
    return { app: firebaseAdminApp, auth: firebaseAdminAuth };
  }

  firebaseAdminApp = initializeApp({
    credential: cert({
      projectId: creds.projectId,
      clientEmail: creds.clientEmail,
      privateKey: creds.privateKey,
    }),
    projectId: creds.projectId,
  });

  firebaseAdminAuth = getAuth(firebaseAdminApp);
  console.info(`[FIREBASE-ADMIN-WEB] Initialized successfully for project: ${creds.projectId}`);

  return { app: firebaseAdminApp, auth: firebaseAdminAuth };
}

export type VerifiedFirebaseToken = {
  uid: string;
  email: string;
  emailVerified: boolean;
  raw: DecodedIdToken;
};

export type VerifyTokenResult =
  | { success: true; token: VerifiedFirebaseToken }
  | {
      success: false;
      code: "INVALID_TOKEN" | "TOKEN_EXPIRED" | "TOKEN_REVOKED" | "CONFIG_ERROR";
      message: string;
    };

/**
 * Verifies a Firebase ID token using the Firebase Admin SDK.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  checkRevoked = true,
): Promise<VerifyTokenResult> {
  if (!idToken || typeof idToken !== "string" || !idToken.trim()) {
    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Missing or invalid Firebase ID token.",
    };
  }

  if (!isFirebaseAdminConfigured()) {
    return {
      success: false,
      code: "CONFIG_ERROR",
      message: "Firebase Admin is not configured on the server.",
    };
  }

  try {
    const { auth } = await getFirebaseAdmin();
    const decoded = await auth.verifyIdToken(idToken.trim(), checkRevoked);

    if (!decoded.email) {
      return {
        success: false,
        code: "INVALID_TOKEN",
        message: "Firebase token does not contain an email address.",
      };
    }

    return {
      success: true,
      token: {
        uid: decoded.uid,
        email: decoded.email.toLowerCase(),
        emailVerified: Boolean(decoded.email_verified),
        raw: decoded,
      },
    };
  } catch (error: any) {
    const errorCode = error?.code || "";
    const errorMessage = error?.message || String(error);

    if (errorCode === "auth/id-token-expired") {
      return {
        success: false,
        code: "TOKEN_EXPIRED",
        message: "Your session has expired. Please sign in again.",
      };
    }
    if (errorCode === "auth/id-token-revoked") {
      return {
        success: false,
        code: "TOKEN_REVOKED",
        message: "Your session was revoked. Please sign in again.",
      };
    }
    if (errorMessage.includes("Firebase Admin is not configured")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: "Firebase Admin is not configured on the server.",
      };
    }

    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Invalid authentication token. Please sign in again.",
    };
  }
}

/**
 * Creates a Firebase session cookie from an ID token.
 * Default expiration is 5 days (in milliseconds).
 */
export async function createFirebaseSessionCookie(
  idToken: string,
  expiresInMs = 5 * 24 * 60 * 60 * 1000,
): Promise<
  | { success: true; sessionCookie: string }
  | { success: false; code: "INVALID_TOKEN" | "CONFIG_ERROR"; message: string }
> {
  if (!idToken || typeof idToken !== "string" || !idToken.trim()) {
    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Missing or invalid Firebase ID token.",
    };
  }

  if (!isFirebaseAdminConfigured()) {
    return {
      success: false,
      code: "CONFIG_ERROR",
      message: "Firebase Admin is not configured on the server.",
    };
  }

  try {
    const { auth } = await getFirebaseAdmin();
    const sessionCookie = await auth.createSessionCookie(idToken.trim(), { expiresIn: expiresInMs });
    return { success: true, sessionCookie };
  } catch (error: any) {
    const errorMessage = error?.message || String(error);
    if (errorMessage.includes("Firebase Admin is not configured")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: "Firebase Admin is not configured on the server.",
      };
    }
    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Failed to create Firebase session cookie.",
    };
  }
}

export type VerifiedFirebaseSessionToken = {
  uid: string;
  email: string;
  emailVerified: boolean;
  raw: DecodedIdToken;
};

export type VerifySessionResult =
  | { success: true; token: VerifiedFirebaseSessionToken }
  | {
      success: false;
      code: "INVALID_TOKEN" | "TOKEN_EXPIRED" | "TOKEN_REVOKED" | "CONFIG_ERROR";
      message: string;
    };

/**
 * Verifies a Firebase session cookie.
 */
export async function verifyFirebaseSessionCookie(
  sessionCookie: string,
  checkRevoked = true,
): Promise<VerifySessionResult> {
  if (!sessionCookie || typeof sessionCookie !== "string" || !sessionCookie.trim()) {
    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Missing or invalid Firebase session cookie.",
    };
  }

  if (!isFirebaseAdminConfigured()) {
    return {
      success: false,
      code: "CONFIG_ERROR",
      message: "Firebase Admin is not configured on the server.",
    };
  }

  try {
    const { auth } = await getFirebaseAdmin();
    const decoded = await auth.verifySessionCookie(sessionCookie.trim(), checkRevoked);

    return {
      success: true,
      token: {
        uid: decoded.uid,
        email: (decoded.email || "").toLowerCase(),
        emailVerified: Boolean(decoded.email_verified),
        raw: decoded,
      },
    };
  } catch (error: any) {
    const errorCode = error?.code || "";
    const errorMessage = error?.message || String(error);

    if (errorCode === "auth/session-cookie-expired") {
      return {
        success: false,
        code: "TOKEN_EXPIRED",
        message: "Session cookie has expired.",
      };
    }
    if (errorCode === "auth/session-cookie-revoked") {
      return {
        success: false,
        code: "TOKEN_REVOKED",
        message: "Session cookie has been revoked.",
      };
    }
    if (errorMessage.includes("Firebase Admin is not configured")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: "Firebase Admin is not configured on the server.",
      };
    }

    return {
      success: false,
      code: "INVALID_TOKEN",
      message: "Invalid session cookie.",
    };
  }
}

export async function getFirebaseUserByEmail(email: string): Promise<UserRecord | null> {
  if (!isFirebaseAdminConfigured()) return null;
  const { auth } = await getFirebaseAdmin();
  try {
    return await auth.getUserByEmail(email.trim().toLowerCase());
  } catch (error: any) {
    if (error?.code === "auth/user-not-found") return null;
    throw error;
  }
}

export async function getFirebaseUserByUid(uid: string): Promise<UserRecord | null> {
  if (!isFirebaseAdminConfigured()) return null;
  const { auth } = await getFirebaseAdmin();
  try {
    return await auth.getUser(uid);
  } catch (error: any) {
    if (error?.code === "auth/user-not-found") return null;
    throw error;
  }
}
