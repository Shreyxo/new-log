import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/permissions";
import { listForUser } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

/**
 * Inbox polled by the notification bell (F17). A route handler rather than a
 * server action: Next.js queues server actions, so a poll would hold up the
 * user's own saves and navigation.
 */
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Please sign in" }, { status: 401 });
    return NextResponse.json(await listForUser(user.id, 20));
  } catch (error) {
    console.error("notifications poll failed", error);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
