import { ApiDomainError } from "./errors.js";

export type SupabaseStorageConfig = {
  url: string;
  serviceKey: string;
  bucket: string;
};

/**
 * Production and staging hosts (Render/Vercel) have ephemeral filesystems.
 * Use Supabase Storage whenever explicitly selected, or in production when
 * Supabase credentials are configured.
 */
export function useSupabaseStorage(): boolean {
  if (process.env.UPLOAD_PROVIDER === "supabase") return true;
  return Boolean(
    process.env.NODE_ENV === "production" &&
      process.env.SUPABASE_URL?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
  );
}

/**
 * Validates and returns the configured private Supabase Storage settings
 * without falling back to hardcoded production bucket names.
 */
export function getSupabaseStorageConfig(): SupabaseStorageConfig {
  const url = (process.env.SUPABASE_URL ?? "").trim().replace(/\/$/, "");
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const bucket = (
    process.env.SUPABASE_PRIVATE_BUCKET ||
    process.env.SUPABASE_BUCKET ||
    ""
  ).trim();

  if (!url || !serviceKey || !bucket) {
    throw new ApiDomainError(
      "UPLOAD_NOT_CONFIGURED",
      "Private uploads are not configured. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_PRIVATE_BUCKET (or SUPABASE_BUCKET).",
      500,
    );
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Invalid protocol");
    }
  } catch {
    throw new ApiDomainError(
      "UPLOAD_NOT_CONFIGURED",
      "Configured SUPABASE_URL is not a valid URL.",
      500,
    );
  }

  return { url, serviceKey, bucket };
}

/**
 * Uploads an object into a pre-created private Supabase Storage bucket.
 * Never auto-creates buckets or alters bucket visibility.
 */
export async function uploadToSupabaseStorage(params: {
  objectPath: string;
  bytes: Buffer;
  contentType: string;
  failureLabel: string;
}): Promise<string> {
  const { url, serviceKey, bucket } = getSupabaseStorageConfig();
  const encodedPath = params.objectPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  const upload = await fetch(
    `${url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        "content-type": params.contentType,
        "x-upsert": "false",
      },
      body: new Uint8Array(params.bytes),
    },
  );

  if (!upload.ok) {
    let details = "";
    try {
      const payload = (await upload.json()) as { message?: string; error?: string };
      details = payload.message || payload.error || "";
    } catch {
      details = "";
    }

    if (/bucket.*not found/i.test(details)) {
      throw new ApiDomainError(
        "UPLOAD_BUCKET_MISSING",
        `Configured Supabase bucket "${bucket}" does not exist. Create it as a private bucket in Supabase Storage before uploading.`,
        502,
      );
    }

    throw new ApiDomainError("UPLOAD_FAILED", params.failureLabel, 502);
  }

  return Buffer.from(`${bucket}/${params.objectPath}`).toString("base64url");
}
