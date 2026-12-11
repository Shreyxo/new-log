import { NextResponse } from "next/server";
import path from "node:path";
import { backendApi, backendRawApi, BackendApiError } from "@/lib/backend-api";
import { AppError } from "@/lib/errors";
import { readPrivateUpload, type StoredUpload } from "@/lib/upload";

export const dynamic = "force-dynamic";

function safeInlineFileName(fileRef: string, contentType: string): string {
  const ext =
    path.extname(fileRef).toLowerCase() ||
    (contentType === "application/pdf"
      ? ".pdf"
      : contentType === "image/png"
        ? ".png"
        : ".jpg");
  return `document${ext.replace(/[^a-z0-9.]/gi, "")}`;
}

/** Streams a private upload only to a user who can access its owning group. */
export async function GET(_request: Request, { params }: { params: { fileRef: string } }) {
  const fileUrl = `/api/files/${params.fileRef}`;
  try {
    await backendApi<{ allowed: boolean }>(
      `/v1/files/authorize?fileUrl=${encodeURIComponent(fileUrl)}`,
    );

    let stored: StoredUpload;
    try {
      stored = await readPrivateUpload(fileUrl);
    } catch (localErr) {
      if (localErr instanceof AppError && localErr.code === "FILE_NOT_FOUND") {
        // Fallback to backend API storage when Supabase credentials or local uploads reside on apps/api.
        stored = await backendRawApi(
          `/v1/files/content?fileUrl=${encodeURIComponent(fileUrl)}`,
        );
      } else {
        throw localErr;
      }
    }

    const fileName = safeInlineFileName(params.fileRef, stored.contentType);
    return new Response(new Uint8Array(stored.bytes), {
      headers: {
        "Content-Type": stored.contentType,
        "Content-Length": String(stored.bytes.byteLength),
        "Content-Disposition": `inline; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof BackendApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof AppError) {
      const status =
        error.code === "FILE_NOT_FOUND"
          ? 404
          : error.code === "UNAUTHENTICATED"
            ? 401
            : error.code === "FORBIDDEN"
              ? 403
              : 500;
      return NextResponse.json({ error: error.message }, { status });
    }
    const message = error instanceof Error ? error.message : "File retrieval failed";
    const lower = message.toLowerCase();
    const status = lower.includes("authentication")
      ? 401
      : lower.includes("not found")
        ? 404
        : lower.includes("access") || lower.includes("forbidden")
          ? 403
          : 503;
    return NextResponse.json({ error: message }, { status });
  }
}
