import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, onIdTokenChanged, type User } from "firebase/auth";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "AIzaSyCFnHQeyTE2EoejzTgDwAZ1rVsD_fH5Ak",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "be-log-8f474.firebaseapp.com",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "be-log-8f474",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "be-log-8f474.firebasestorage.app",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "552102045258",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "1:552102045258:web:829bb3ddfe92519a0f28b3",
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

export const auth = (() => {
  try {
    return getAuth(app);
  } catch (err) {
    console.warn("[FIREBASE] getAuth initialization error (bypassed for build/prerender):", err);
    return {} as ReturnType<typeof getAuth>;
  }
})();

// Synchronization state management
let sessionSyncUnsubscribe: (() => void) | null = null;
let lastSyncedIdToken: string | null = null;
let activeSyncPromise: Promise<boolean> | null = null;
let isSigningOut = false;

/**
 * Synchronizes a client Firebase ID token to the server HTTP-only session cookie (__session).
 * Deduplicates in-flight calls and avoids redundant server roundtrips when the token has not changed.
 */
export async function syncFirebaseSession(idToken: string): Promise<boolean> {
  if (!idToken || typeof idToken !== "string" || !idToken.trim()) {
    return false;
  }

  // Prevent sync calls while logout is in progress
  if (isSigningOut) {
    return false;
  }

  // If this exact token was already synced successfully, avoid redundant requests
  if (idToken === lastSyncedIdToken) {
    return true;
  }

  // If a sync is already in flight for this token, join that promise
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    try {
      const res = await fetch("/api/auth/firebase-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idToken }),
      });

      if (res.ok) {
        lastSyncedIdToken = idToken;
        return true;
      }
      return false;
    } catch (error) {
      console.error("[AUTH] Failed to synchronize Firebase session cookie:", error);
      return false;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

/**
 * Clears the server session cookie (__session).
 * Sets isSigningOut flag to prevent concurrent sync races during sign-out.
 */
export async function clearFirebaseSession(): Promise<boolean> {
  isSigningOut = true;
  lastSyncedIdToken = null;
  try {
    const res = await fetch("/api/auth/firebase-session", {
      method: "DELETE",
    });
    return res.ok;
  } catch (error) {
    console.error("[AUTH] Failed to clear Firebase session cookie:", error);
    return false;
  } finally {
    isSigningOut = false;
  }
}

/**
 * Listens to client auth state and token changes, keeping the server session cookie in sync.
 * Guarantees singleton listener initialization and provides clean unsubscribe.
 */
export function initSessionSync(): () => void {
  // Singleton protection: return active unsubscribe if listener is already registered
  if (sessionSyncUnsubscribe) {
    return sessionSyncUnsubscribe;
  }

  const unsubscribe = onIdTokenChanged(auth, async (user: User | null) => {
    if (isSigningOut) {
      return;
    }

    if (user) {
      try {
        const idToken = await user.getIdToken();
        await syncFirebaseSession(idToken);
      } catch (err) {
        console.warn("[AUTH] Failed to get refreshed ID token for session sync:", err);
      }
    } else {
      if (lastSyncedIdToken !== null) {
        await clearFirebaseSession();
      }
    }
  });

  sessionSyncUnsubscribe = () => {
    unsubscribe();
    sessionSyncUnsubscribe = null;
    lastSyncedIdToken = null;
  };

  return sessionSyncUnsubscribe;
}

/**
 * Resets the session sync state. Primarily used in test suites.
 */
export function resetSessionSyncForTesting(): void {
  if (sessionSyncUnsubscribe) {
    sessionSyncUnsubscribe();
    sessionSyncUnsubscribe = null;
  }
  lastSyncedIdToken = null;
  activeSyncPromise = null;
  isSigningOut = false;
}

export default app;
