import { type NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { canAccessPath, homeForRole } from "@/lib/roles";

/**
 * Protects /student, /guide and /hod.
 *
 * Edge runtime constraint: Do NOT import firebase-admin in middleware.
 * Middleware only checks cookie presence (__session and next-auth.session-token).
 * Cryptographic token verification and authoritative role permissions
 * are enforced in Server Components / Actions (via lib/session.ts and lib/permissions.ts).
 */
export async function middleware(req: NextRequest) {
  // If authentication is disabled for development / testing, allow all routes
  if (process.env.DISABLE_AUTH === "true") {
    return NextResponse.next();
  }

  const hasFirebaseSession = req.cookies.has("__session");

  let nextAuthToken = null;
  try {
    nextAuthToken = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET || "dev-only-secret-change-me-0123456789abcdef",
    });
  } catch {
    nextAuthToken = null;
  }

  const hasNextAuthCookie =
    req.cookies.has("next-auth.session-token") ||
    req.cookies.has("__Secure-next-auth.session-token");
  const hasNextAuthSession = Boolean(nextAuthToken) || hasNextAuthCookie;

  // If neither Firebase nor NextAuth session is present, redirect to login
  if (!hasFirebaseSession && !hasNextAuthSession) {
    const loginUrl = new URL("/login", req.url);
    const destination = req.nextUrl.pathname + req.nextUrl.search;
    loginUrl.searchParams.set("next", destination);
    return NextResponse.redirect(loginUrl);
  }

  // If NextAuth session is present with role claim, enforce role routing
  if (nextAuthToken?.role) {
    const role = nextAuthToken.role as string;
    const { pathname } = req.nextUrl;
    if (!canAccessPath(role, pathname)) {
      return NextResponse.redirect(new URL(homeForRole(role), req.url));
    }
  }

  // If Firebase session cookie is present, allow pass-through to Server Components
  return NextResponse.next();
}

export default middleware;

export const config = {
  matcher: ["/student/:path*", "/guide/:path*", "/hod/:path*"],
};
