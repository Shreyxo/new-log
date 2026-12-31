"use server";

import { getCurrentUser } from "@/lib/permissions";
import { AppError } from "@/lib/errors";
import { markAllRead } from "@/lib/services/notifications";

/** In-app inbox (F17): mark-all-read. The bell polls /api/notifications. */

export async function markAllReadAction() {
  try {
    const user = await getCurrentUser();
    if (!user) throw new AppError("UNAUTHENTICATED", "Please sign in");
    await markAllRead(user.id);
    return { success: true, data: undefined } as const;
  } catch (error) {
    if (error instanceof AppError) return { success: false, error: error.message } as const;
    console.error("notifications action failed", error);
    return { success: false, error: "Something went wrong. Please try again." } as const;
  }
}
