"use client";

import { useEffect } from "react";
import { initSessionSync } from "@/lib/firebase";

/**
 * Mounts the singleton Firebase ID-token -> HTTP-only __session cookie listener
 * in the browser without importing client Firebase code into Server Components.
 */
export function FirebaseSessionSync() {
  useEffect(() => {
    const unsubscribe = initSessionSync();
    return () => {
      unsubscribe();
    };
  }, []);

  return null;
}
