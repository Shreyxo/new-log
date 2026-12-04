import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { getNextAuthSecret } from "@/lib/auth-env";
import { authenticate, authenticateWithFirebase } from "@/lib/services/auth";
import { RATE_LIMITS, rateLimit } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validation/auth";

/**
 * NextAuth (credentials, JWT sessions). The session carries `user.id` and
 * `user.role`, which every server-side permission check reads from.
 */
export function getAuthOptions(): NextAuthOptions {
  return {
    secret: getNextAuthSecret(),
    session: { strategy: "jwt" },
    pages: { signIn: "/login" },
    providers: [
      CredentialsProvider({
        name: "Firebase and Credentials",
        credentials: {
          email: { label: "Email", type: "email" },
          password: { label: "Password", type: "password" },
          idToken: { label: "Firebase ID Token", type: "text" },
        },
        async authorize(credentials) {
          // 1. Firebase ID Token flow (Primary for registered & migrated users)
          if (credentials?.idToken && typeof credentials.idToken === "string" && credentials.idToken.trim()) {
            const trimmedToken = credentials.idToken.trim();
            const tokenFingerprint = trimmedToken.slice(0, 32);

            const limit = await rateLimit(
              `login:token:${tokenFingerprint}`,
              RATE_LIMITS.login.limit,
              RATE_LIMITS.login.windowMs,
              { sensitive: true },
            );
            if (!limit.ok) {
              throw new Error("RATE_LIMITED");
            }

            const result = await authenticateWithFirebase(trimmedToken);
            if (!result.ok) {
              if (result.reason === "EMAIL_NOT_VERIFIED") {
                throw new Error("EMAIL_NOT_VERIFIED");
              }
              if (result.reason === "ACCOUNT_INACTIVE") {
                throw new Error("ACCOUNT_INACTIVE");
              }
              if (result.reason === "RATE_LIMITED") {
                throw new Error("RATE_LIMITED");
              }
              return null;
            }
            return {
              id: result.user.id,
              name: result.user.name,
              email: result.user.email,
              role: result.user.role,
            };
          }

          // 2. Legacy credentials / migration flow (for users not yet in Firebase)
          const parsed = loginSchema.safeParse(credentials);
          if (!parsed.success) return null;

          // Throttle login attempts per email address
          const limit = await rateLimit(
            `login:${parsed.data.email}`,
            RATE_LIMITS.login.limit,
            RATE_LIMITS.login.windowMs,
            { sensitive: true },
          );
          if (!limit.ok) {
            throw new Error("RATE_LIMITED");
          }

          const result = await authenticate(parsed.data.email, parsed.data.password);
          if (!result.ok) {
            if (result.reason === "EMAIL_NOT_VERIFIED") {
              throw new Error("EMAIL_NOT_VERIFIED");
            }
            if (result.reason === "ACCOUNT_INACTIVE") {
              throw new Error("ACCOUNT_INACTIVE");
            }
            if (result.reason === "MIGRATED_TO_FIREBASE") {
              throw new Error("MIGRATED_TO_FIREBASE");
            }
            return null;
          }

          return {
            id: result.user.id,
            name: result.user.name,
            email: result.user.email,
            role: result.user.role,
          };
        },
      }),
    ],
    callbacks: {
      async redirect({ url, baseUrl }) {
        let base = baseUrl;
        if ((base.includes("localhost") || !base) && process.env.VERCEL_URL) {
          base = `https://${process.env.VERCEL_URL}`;
        }

        if (url.startsWith("/")) {
          return `${base}${url}`;
        }

        try {
          const parsedUrl = new URL(url);
          const parsedBase = new URL(base);
          if (
            parsedUrl.origin === parsedBase.origin ||
            (process.env.VERCEL_URL && parsedUrl.hostname === process.env.VERCEL_URL)
          ) {
            return url;
          }
        } catch {
          // Ignore URL parsing errors
        }

        return `${base}/login`;
      },
      async jwt({ token, user }) {
        if (user) {
          token.id = user.id;
          token.role = (user as { role?: string }).role ?? "STUDENT";
        }
        return token;
      },
      async session({ session, token }) {
        if (session.user) {
          session.user.id = token.id as string;
          session.user.role = token.role as string;
        }
        return session;
      },
    },
  };
}

export const authOptions: NextAuthOptions = {
  get secret() {
    return getNextAuthSecret();
  },
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: getAuthOptions().providers,
  callbacks: getAuthOptions().callbacks,
};
