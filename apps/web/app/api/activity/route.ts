import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/permissions";
import { listRecentActivity } from "@/lib/services/activity";

export const dynamic = "force-dynamic";

/**
 * Feed polled by the "Recent activity" panel. The scope is resolved from the
 * signed-in user on the server, so a client can never ask for another role's
 * feed. A route handler rather than a server action: Next.js queues server
 * actions, so a poll would hold up the user's own saves and navigation.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    const limit = Number(request.nextUrl.searchParams.get("limit")) || 12;
    return NextResponse.json(await listRecentActivity({ id: user.id, role: user.role }, limit));
  } catch (error) {
    console.error("recent activity failed", error);
    return NextResponse.json({ error: "Could not load recent activity" }, { status: 500 });
  }
}
