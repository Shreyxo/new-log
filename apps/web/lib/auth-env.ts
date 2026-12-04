/**
 * Edge-safe authentication environment guards.
 * No Node-only or database imports so middleware.ts (Edge Runtime) can share
 * identical production safety rules with Server Components and NextAuth.
 */

export function isAuthDisabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.DISABLE_AUTH === "true";
}

export function getNextAuthSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim();
  if (secret) {
    return secret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Missing NEXTAUTH_SECRET environment variable. Refusing to fall back to an insecure secret in production.",
    );
  }

  return "dev-only-nextauth-secret-not-for-production";
}
