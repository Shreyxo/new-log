import "server-only";

import { createHmac } from "node:crypto";
import { getCurrentUser } from "@/lib/permissions";

export class BackendApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly status = 500,
  ) {
    super(message);
    this.name = "BackendApiError";
  }
}

function internalToken(userId: string): string {
  const raw =
    process.env.API_INTERNAL_SECRET?.trim() ||
    "ac4c6719ebe8431a9cdf0828e8541d72080ae074eb2c4c6c9757d6c40020db80e7569048d565488fa425322c3528805e7454b536a96a406dbda0793c5cc99c8c";
  const secret = raw.replace(/^["']|["']$/g, "").trim();
  if (!secret || secret.length < 32) {
    throw new Error("API_INTERNAL_SECRET must contain at least 32 characters.");
  }
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, aud: "be-logbook-api", exp: Math.floor(Date.now() / 1000) + 60 }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

async function performBackendFetch(
  userId: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const isProd = process.env.NODE_ENV === "production";
  const configuredUrl = (process.env.API_SERVICE_URL || process.env.API_BASE_URL || "").trim();
  // No hard-coded production fallback: without an explicit API_SERVICE_URL /
  // API_BASE_URL a production (or staging) deployment must fail loudly with
  // API_NOT_CONFIGURED below instead of silently calling the production
  // backend (which rejects the caller's HMAC as "Authentication required"
  // and would mix staging traffic into production).
  const baseUrl = configuredUrl || (isProd ? "" : "http://127.0.0.1:4000");

  if (!baseUrl) {
    throw new BackendApiError(
      "API_BASE_URL is not configured in Vercel environment variables. Please add API_BASE_URL pointing to your Render service URL (e.g. https://your-service.onrender.com).",
      "API_NOT_CONFIGURED",
      500,
    );
  }

  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${internalToken(userId)}`);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const baseWithSlash = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const relativePath = path.startsWith("/") ? path.slice(1) : path;
  const targetUrl = new URL(relativePath, baseWithSlash);

  try {
    return await fetch(targetUrl, {
      ...init,
      cache: "no-store",
      headers,
    });
  } catch (error) {
    console.error(`[backend-api] fetch failed to ${targetUrl.toString()}:`, error);
    throw new BackendApiError(
      `Could not reach backend API at ${baseUrl}. Please verify your Render service is Live and reachable.`,
      "BACKEND_UNREACHABLE",
      502,
    );
  }
}

async function backendFetch<T>(userId: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await performBackendFetch(userId, path, init);
  const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!response.ok) {
    throw new BackendApiError(
      body.error ?? `Backend request failed (${response.status}).`,
      body.code,
      response.status,
    );
  }
  return body;
}

export async function backendRawApi(
  path: string,
  init: RequestInit = {},
): Promise<{ bytes: Buffer; contentType: string }> {
  const user = await getCurrentUser();
  if (!user?.id) throw new Error("Authentication required.");

  const response = await performBackendFetch(user.id, path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new BackendApiError(
      body.error ?? `Backend request failed (${response.status}).`,
      body.code,
      response.status,
    );
  }

  const contentType = response.headers.get("content-type") || "application/octet-stream";
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, contentType };
}

export async function backendSystemApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  return backendFetch<T>("system", path, init);
}

export async function backendApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const user = await getCurrentUser();
  if (!user?.id) throw new Error("Authentication required.");
  return backendFetch<T>(user.id, path, init);
}
