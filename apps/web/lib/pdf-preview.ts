"use client";

export type LoadedFile =
  | { kind: "pdf"; bytes: Uint8Array }
  | { kind: "image"; dataUrl: string };

type PdfJsModule = typeof import("pdfjs-dist");

let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function getPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((mod) => {
      const pdfjs = mod as unknown as PdfJsModule;
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return pdfjs;
    });
  }
  return pdfJsPromise;
}

const fileCache = new Map<string, Promise<LoadedFile>>();
const thumbCache = new Map<string, string>();

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, max = 60) {
  if (cache.size >= max) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Fetches a file once and caches its raw bytes for thumbnail and lightbox rendering. */
export function loadGalleryFile(fileUrl: string): Promise<LoadedFile> {
  const existing = fileCache.get(fileUrl);
  if (existing) return existing;

  const promise = (async (): Promise<LoadedFile> => {
    const res = await fetch(fileUrl, { credentials: "same-origin" });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error || `Could not load file (HTTP ${res.status}).`);
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error("The uploaded file is empty.");
    }

    const bytes = new Uint8Array(buffer);
    if (contentType.startsWith("image/")) {
      return { kind: "image", dataUrl: bytesToDataUrl(bytes, contentType) };
    }
    return { kind: "pdf", bytes };
  })();

  promise.catch(() => {
    // Allow retries on transient failures.
    fileCache.delete(fileUrl);
  });

  setBoundedCache(fileCache, fileUrl, promise);
  return promise;
}

async function renderPageToDataUrl(
  pdfDoc: Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>,
  pageNumber: number,
  targetWidth: number,
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.max(0.5, Math.min(3, targetWidth / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context is unavailable.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL("image/png");
  } finally {
    page.cleanup();
  }
}

/** Renders page 1 of a PDF (or returns the image data URL) for gallery card thumbnails. */
export async function renderPdfThumbDataUrl(
  fileUrl: string,
  targetWidth = 520,
): Promise<string> {
  const cached = thumbCache.get(fileUrl);
  if (cached) return cached;

  const loaded = await loadGalleryFile(fileUrl);
  if (loaded.kind === "image") {
    setBoundedCache(thumbCache, fileUrl, loaded.dataUrl);
    return loaded.dataUrl;
  }

  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: loaded.bytes.slice(),
    isEvalSupported: false,
  });
  const pdfDoc = await loadingTask.promise;
  try {
    const dataUrl = await renderPageToDataUrl(pdfDoc, 1, targetWidth);
    setBoundedCache(thumbCache, fileUrl, dataUrl);
    return dataUrl;
  } finally {
    await pdfDoc.destroy();
  }
}

/** Streams rendered pages for a PDF file so page 1 appears immediately in the lightbox. */
export async function renderPdfDocumentPages(
  fileUrl: string,
  options: {
    targetWidth?: number;
    signal?: AbortSignal;
    onMetadata?: (totalPages: number) => void;
    onPage: (pageNumber: number, dataUrl: string) => void;
  },
): Promise<{ kind: "image"; dataUrl: string } | { kind: "pdf"; totalPages: number }> {
  const loaded = await loadGalleryFile(fileUrl);
  if (options.signal?.aborted) return { kind: "pdf", totalPages: 0 };

  if (loaded.kind === "image") {
    return loaded;
  }

  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: loaded.bytes.slice(),
    isEvalSupported: false,
  });
  const pdfDoc = await loadingTask.promise;
  try {
    const totalPages = pdfDoc.numPages;
    options.onMetadata?.(totalPages);
    const width = options.targetWidth ?? 1100;

    for (let pageNo = 1; pageNo <= totalPages; pageNo += 1) {
      if (options.signal?.aborted) break;
      const dataUrl = await renderPageToDataUrl(pdfDoc, pageNo, width);
      if (options.signal?.aborted) break;
      options.onPage(pageNo, dataUrl);
    }

    return { kind: "pdf", totalPages };
  } finally {
    await pdfDoc.destroy();
  }
}
