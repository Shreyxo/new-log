import "server-only";

import type { App } from "firebase-admin/app";
import type { Auth, DecodedIdToken, UserRecord } from "firebase-admin/auth";

let firebaseAdminApp: App | null = null;
let firebaseAdminAuth: Auth | null = null;

export function normalizeFirebasePrivateKey(rawPrivateKey: string): string {
  return rawPrivateKey
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r/g, "")
    .trim();
}

function validateProjectConsistency(
  envProjectId: string,
  clientEmail?: string,
  jsonProjectId?: string,
): void {
  const publicProjectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();

  if (jsonProjectId && envProjectId !== jsonProjectId) {
    throw new Error(
      `Firebase Admin configuration mismatch: FIREBASE_PROJECT_ID (${envProjectId}) does not match service account project_id (${jsonProjectId}).`,
    );
  }

  if (publicProjectId && envProjectId !== publicProjectId) {
    throw new Error(
      `Firebase Admin configuration mismatch: FIREBASE_PROJECT_ID (${envProjectId}) does not match NEXT_PUBLIC_FIREBASE_PROJECT_ID (${publicProjectId}).`,
    );
  }

  if (clientEmail) {
    const match = clientEmail.match(/@([a-z0-9-]+)\.iam\.gserviceaccount\.com$/i);
    if (match?.[1] && match[1].toLowerCase() !== envProjectId.toLowerCase()) {
      throw new Error(
        `Firebase Admin configuration mismatch: service account domain (${match[1]}) does not match FIREBASE_PROJECT_ID (${envProjectId}).`,
      );
    }
  }
}

export function getServiceAccountCredentials() {
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const publicProjectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();

  // Option 1: Direct JSON service account key via environment variable
  const jsonKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (jsonKey) {
    let parsed: { project_id?: string; projectId?: string; client_email?: string; clientEmail?: string; private_key?: string; privateKey?: string };
    try {
      parsed = JSON.parse(jsonKey);
    } catch {
      throw new Error("Firebase Admin configuration error: FIREBASE_SERVICE_ACCOUNT_KEY is not valid JSON.");
    }
    const jsonProjectId = (parsed.project_id || parsed.projectId || "").trim();
    const clientEmail = (parsed.client_email || parsed.clientEmail || "").trim();
    const rawPrivateKey = parsed.private_key || parsed.privateKey || "";

    if (!envProjectId) {
      throw new Error(
        "Firebase Admin configuration error: FIREBASE_PROJECT_ID is required. Refusing to fall back to a default project.",
      );
    }

    if (!clientEmail || !rawPrivateKey) {
      throw new Error("Firebase Admin configuration error: service account JSON is missing client_email or private_key.");
    }

    validateProjectConsistency(envProjectId, clientEmail, jsonProjectId || undefined);
    return {
      projectId: envProjectId,
      clientEmail,
      privateKey: normalizeFirebasePrivateKey(rawPrivateKey),
    };
  }

  // Option 2: Individual environment variables
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();

  if (clientEmail || rawPrivateKey) {
    if (!envProjectId) {
      throw new Error(
        "Firebase Admin configuration error: FIREBASE_PROJECT_ID is required. Refusing to fall back to a default project.",
      );
    }
    if (!clientEmail || !rawPrivateKey) {
      throw new Error(
        "Firebase Admin configuration error: both FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY are required.",
      );
    }
    validateProjectConsistency(envProjectId, clientEmail);
    return {
      projectId: envProjectId,
      clientEmail,
      privateKey: normalizeFirebasePrivateKey(rawPrivateKey),
    };
  }

  if (envProjectId && publicProjectId && envProjectId !== publicProjectId) {
    validateProjectConsistency(envProjectId);
  }

  return null;
}

export function isFirebaseAdminConfigured(): boolean {
  if (firebaseAdminAuth) return true;
  try {
    return getServiceAccountCredentials() !== null;
  } catch {
    return false;
  }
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
      "Firebase Admin is not configured. Please set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_KEY).",
    );
  }

  const { initializeApp, getApps, cert } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");

  const existingApps = getApps();
  if (existingApps.length > 0 && existingApps[0]) {
    const existingProjectId = existingApps[0].options?.projectId;
    if (existingProjectId && existingProjectId !== creds.projectId) {
      throw new Error(
        `Firebase Admin configuration mismatch: initialized app (${existingProjectId}) does not match FIREBASE_PROJECT_ID (${creds.projectId}).`,
      );
    }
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
    if (errorMessage.includes("Firebase Admin is not configured") || errorMessage.includes("Firebase Admin configuration")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: errorMessage,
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

  try {
    const { auth } = await getFirebaseAdmin();
    const sessionCookie = await auth.createSessionCookie(idToken.trim(), { expiresIn: expiresInMs });
    return { success: true, sessionCookie };
  } catch (error: any) {
    const errorMessage = error?.message || String(error);
    if (errorMessage.includes("Firebase Admin is not configured") || errorMessage.includes("Firebase Admin configuration")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: errorMessage,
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
    if (errorMessage.includes("Firebase Admin is not configured") || errorMessage.includes("Firebase Admin configuration")) {
      return {
        success: false,
        code: "CONFIG_ERROR",
        message: errorMessage,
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
