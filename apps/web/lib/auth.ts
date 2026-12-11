import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { authenticate } from "@/lib/services/auth";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimit } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validation/auth";

/**
 * NextAuth (credentials, JWT sessions). The session carries `user.id`,
 * `user.role`, and `tokenVersion`, checked against the database so password
 * resets immediately invalidate existing sessions.
 */
export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET || "dev-only-secret-change-me-0123456789abcdef",
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const limit = await rateLimit(
          `login:${parsed.data.email}`,
          RATE_LIMITS.login.limit,
          RATE_LIMITS.login.windowMs,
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
          tokenVersion: result.user.tokenVersion,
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
        token.tokenVersion = (user as { tokenVersion?: number }).tokenVersion ?? 0;
        token.invalidated = false;
        return token;
      }

      if (token.id) {
        try {
          const dbUser = await prisma.user.findUnique({
            where: { id: token.id },
            select: { tokenVersion: true, active: true },
          });
          if (!dbUser || !dbUser.active || dbUser.tokenVersion !== (token.tokenVersion ?? 0)) {
            token.invalidated = true;
            delete token.id;
            delete token.role;
          }
        } catch (err) {
          console.error("[AUTH] Failed to validate tokenVersion:", err);
        }
      }

      return token;
    },
    async session({ session, token }) {
      if (token.invalidated || !token.id) {
        return { ...session, user: undefined as never };
      }
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
      }
      return session;
    },
  },
};
