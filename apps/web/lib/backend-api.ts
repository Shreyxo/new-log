import "server-only";

import { createHmac, randomUUID } from "node:crypto";
import { getCurrentUser } from "@/lib/permissions";

export class BackendApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly status = 500,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = "BackendApiError";
  }
}

export function getApiInternalSecret(): string {
  const raw = process.env.API_INTERNAL_SECRET?.trim() ?? "";
  const secret = raw.replace(/^["']|["']$/g, "").trim();
  if (!secret || secret.length < 32) {
    throw new BackendApiError(
      "API_INTERNAL_SECRET is missing or shorter than 32 characters. Configure a strong shared secret.",
      "API_NOT_CONFIGURED",
      500,
    );
  }
  return secret;
}

export function getBackendBaseUrl(): string {
  const configuredUrl = (
    process.env.API_SERVICE_URL ||
    process.env.API_BASE_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    ""
  ).trim();

  if (!configuredUrl) {
    throw new BackendApiError(
      "Missing backend API URL. Set API_BASE_URL (or API_SERVICE_URL / NEXT_PUBLIC_API_URL) explicitly; refusing to fall back to a hardcoded endpoint.",
      "API_NOT_CONFIGURED",
      500,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    throw new BackendApiError(
      "Configured backend API URL is invalid.",
      "API_NOT_CONFIGURED",
      500,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BackendApiError(
      "Configured backend API URL must use http or https.",
      "API_NOT_CONFIGURED",
      500,
    );
  }

  return parsed.toString().replace(/\/$/, "");
}

function internalToken(userId: string): string {
  const secret = getApiInternalSecret();
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, aud: "be-logbook-api", exp: Math.floor(Date.now() / 1000) + 60 }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

async function backendFetch<T>(userId: string, path: string, init: RequestInit = {}): Promise<T> {
  const baseUrl = getBackendBaseUrl();

  const headers = new Headers(init.headers);
  const requestId = headers.get("x-request-id")?.trim() || randomUUID();
  headers.set("authorization", `Bearer ${internalToken(userId)}`);
  headers.set("x-request-id", requestId);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const baseWithSlash = `${baseUrl}/`;
  const relativePath = path.startsWith("/") ? path.slice(1) : path;
  const targetUrl = new URL(relativePath, baseWithSlash);
  const method = init.method ?? "GET";

  let response: Response;
  try {
    response = await fetch(targetUrl, {
      ...init,
      cache: "no-store",
      headers,
    });
  } catch (error) {
    console.error("[backend-api] fetch failed", {
      requestId,
      method,
      origin: targetUrl.origin,
      pathname: targetUrl.pathname,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    throw new BackendApiError(
      `Could not reach backend API at ${baseUrl}. Please verify the backend service is running and reachable.`,
      "BACKEND_UNREACHABLE",
      502,
      requestId,
    );
  }

  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    requestId?: string;
  } & T;
  if (!response.ok) {
    const resolvedRequestId = body.requestId ?? requestId;
    if (response.status >= 500 || !body.code) {
      console.error("[backend-api] backend error response", {
        requestId: resolvedRequestId,
        method,
        pathname: targetUrl.pathname,
        status: response.status,
        code: body.code ?? "NONE",
      });
    }
    throw new BackendApiError(
      body.error ?? `Backend request failed (${response.status}).`,
      body.code,
      response.status,
      resolvedRequestId,
    );
  }
  return body;
}

export async function backendSystemApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  return backendFetch<T>("system", path, init);
}

export async function backendApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const user = await getCurrentUser();
  if (!user?.id) throw new Error("Authentication required.");
  return backendFetch<T>(user.id, path, init);
}
