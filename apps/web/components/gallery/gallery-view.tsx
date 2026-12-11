"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, ImageOff, Loader2, Search } from "lucide-react";

import type { GalleryData, GalleryItem, GalleryKind } from "@/lib/services/gallery";
import { renderPdfDocumentPages, renderPdfThumbDataUrl } from "@/lib/pdf-preview";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const KIND_COPY = {
  CERTIFICATE: {
    title: "Certificates",
    description: "Every competition certificate uploaded by the groups.",
    missingOne: "competition entry has no certificate uploaded",
    missingMany: "competition entries have no certificate uploaded",
  },
  PAPER: {
    title: "Papers",
    description: "Every paper publication upload across the groups.",
    missingOne: "paper has no paper file uploaded",
    missingMany: "papers have no paper file uploaded",
  },
} as const;

const TABS: { kind: GalleryKind; href: string; label: string }[] = [
  { kind: "CERTIFICATE", href: "/hod/gallery/certificates", label: "Certificates" },
  { kind: "PAPER", href: "/hod/gallery/papers", label: "Papers" },
];

/** Thumbnail: image preview or rendered page-1 PDF thumbnail with clean fallback. */
function Thumb({ item }: { item: GalleryItem }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pdfThumbUrl, setPdfThumbUrl] = useState<string | null>(null);
  const [pdfThumbFailed, setPdfThumbFailed] = useState(false);
  const imageRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
    setPdfThumbUrl(null);
    setPdfThumbFailed(false);
    if (item.isImage) {
      if (imageRef.current?.complete) setLoaded(true);
      return;
    }

    let cancelled = false;
    renderPdfThumbDataUrl(item.fileUrl)
      .then((url) => {
        if (!cancelled) setPdfThumbUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPdfThumbFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [item.fileUrl, item.isImage]);

  if (!item.isImage) {
    if (pdfThumbFailed) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 bg-neutral-100 text-neutral-500">
          <FileText className="h-10 w-10" aria-hidden />
          <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white">
            PDF
          </span>
        </div>
      );
    }

    return (
      <div className="relative h-full w-full bg-neutral-50" aria-busy={!pdfThumbUrl}>
        {!pdfThumbUrl ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-neutral-100 text-neutral-500">
            <Loader2 className="h-6 w-6 animate-spin motion-reduce:animate-none" aria-hidden />
            <span className="text-[11px]">Loading PDF…</span>
          </div>
        ) : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pdfThumbUrl}
              alt={`${item.title} preview`}
              className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
            />
            <span className="absolute right-2 top-2 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white shadow-sm">
              PDF
            </span>
          </>
        )}
      </div>
    );
  }

  if (failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-neutral-100 text-neutral-500">
        <ImageOff className="h-10 w-10" aria-hidden />
        <span className="text-xs">Preview unavailable</span>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full bg-neutral-50" aria-busy={!loaded}>
      {!loaded ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-neutral-100 text-neutral-500">
          <Loader2 className="h-6 w-6 animate-spin motion-reduce:animate-none" aria-hidden />
          <span className="text-[11px]">Loading preview…</span>
        </div>
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imageRef}
        src={item.fileUrl}
        alt={item.title}
        loading="lazy"
        decoding="async"
        className={`h-full w-full object-cover transition-[opacity,transform] duration-300 group-hover:scale-[1.02] ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function GalleryCard({ item, onOpen }: { item: GalleryItem; onOpen: (item: GalleryItem) => void }) {
  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={() => onOpen(item)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(item);
        }
      }}
      className="group h-full cursor-pointer overflow-hidden transition-colors hover:border-neutral-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative aspect-[4/3] overflow-hidden border-b bg-neutral-50">
        <Thumb item={item} />
        <Badge className="absolute left-2 top-2" variant="secondary">
          {item.kind === "CERTIFICATE" ? "Certificate" : "Paper"}
        </Badge>
      </div>
      <CardContent className="space-y-1 p-3">
        <p className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {item.groupLabel}
          {item.projectTitle ? ` · ${item.projectTitle}` : ""}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {item.guideName ? `Guide: ${item.guideName}` : "Guide not assigned"}
        </p>
        {item.meta ? (
          <p className="line-clamp-1 text-xs text-muted-foreground">{item.meta}</p>
        ) : null}
        <p className="pt-1 text-[11px] text-muted-foreground">Uploaded {item.uploadedOn}</p>
      </CardContent>
    </Card>
  );
}

type PreviewState =
  | { status: "loading" }
  | { status: "pdf"; pages: string[]; totalPages: number; done: boolean }
  | { status: "image"; url: string }
  | { status: "error"; message: string };

/** Lightbox preview: loads images directly and renders PDF pages via PDF.js on canvas. */
function DialogPreview({ item }: { item: GalleryItem }) {
  const [imageFailed, setImageFailed] = useState(false);
  const [pdfState, setPdfState] = useState<PreviewState>({ status: "loading" });

  useEffect(() => {
    setImageFailed(false);
    if (item.isImage) return;

    const controller = new AbortController();
    setPdfState({ status: "loading" });

    (async () => {
      try {
        let total = 0;
        const result = await renderPdfDocumentPages(item.fileUrl, {
          targetWidth: 1100,
          signal: controller.signal,
          onMetadata: (totalPages) => {
            total = totalPages;
            setPdfState({ status: "pdf", pages: [], totalPages, done: false });
          },
          onPage: (_pageNo, dataUrl) => {
            setPdfState((prev) => {
              const prevPages = prev.status === "pdf" ? prev.pages : [];
              return {
                status: "pdf",
                pages: [...prevPages, dataUrl],
                totalPages: total,
                done: false,
              };
            });
          },
        });
        if (controller.signal.aborted) return;

        if (result.kind === "image") {
          setPdfState({ status: "image", url: result.dataUrl });
        } else {
          setPdfState((prev) =>
            prev.status === "pdf" ? { ...prev, done: true } : prev,
          );
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : "Could not load PDF preview.";
        setPdfState({ status: "error", message });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [item.fileUrl, item.isImage]);

  if (item.isImage) {
    if (imageFailed) {
      return (
        <div className="flex h-[50vh] flex-col items-center justify-center gap-2 text-muted-foreground">
          <ImageOff className="h-10 w-10" aria-hidden />
          <p className="text-sm">Preview unavailable for this image.</p>
        </div>
      );
    }
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={item.fileUrl}
        alt={item.title}
        className="mx-auto max-h-[65vh] w-auto object-contain"
        onError={() => setImageFailed(true)}
      />
    );
  }

  if (pdfState.status === "loading" || (pdfState.status === "pdf" && pdfState.pages.length === 0)) {
    return (
      <div className="flex h-[65vh] flex-col items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="h-7 w-7 animate-spin motion-reduce:animate-none" aria-hidden />
        <p className="text-sm">Loading PDF preview…</p>
      </div>
    );
  }

  if (pdfState.status === "error") {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertCircle className="h-10 w-10 text-destructive" aria-hidden />
        <div className="space-y-1">
          <p className="text-sm font-medium">Could not load PDF preview</p>
          <p className="text-xs text-muted-foreground">{pdfState.message}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild size="sm">
            <a href={item.fileUrl} target="_blank" rel="noreferrer">
              Open original
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={item.fileUrl} download>
              Download
            </a>
          </Button>
        </div>
      </div>
    );
  }

  if (pdfState.status === "image") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={pdfState.url}
        alt={item.title}
        className="mx-auto max-h-[65vh] w-auto object-contain"
      />
    );
  }

  return (
    <div className="flex max-h-[65vh] flex-col overflow-y-auto bg-neutral-200">
      <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-neutral-100/95 px-3 py-1.5 text-xs text-muted-foreground backdrop-blur">
        <span>
          {pdfState.totalPages} {pdfState.totalPages === 1 ? "page" : "pages"}
        </span>
        {!pdfState.done ? (
          <span className="flex items-center gap-1.5">
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            Rendering page {Math.min(pdfState.pages.length + 1, pdfState.totalPages)} of{" "}
            {pdfState.totalPages}…
          </span>
        ) : null}
      </div>
      <div className="space-y-3 p-3">
        {pdfState.pages.map((pageUrl, idx) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={idx}
            src={pageUrl}
            alt={`${item.title} — Page ${idx + 1}`}
            className="mx-auto w-full max-w-3xl rounded border bg-white shadow-sm"
          />
        ))}
      </div>
    </div>
  );
}

/**
 * HOD media gallery (read-only): image thumbnails and PDF previews of every
 * certificate/paper upload, with group filter, search and a lightbox. It is an
 * app screen, not a logbook sheet, so it uses the shadcn dashboard components.
 */
export function GalleryView({ data }: { data: GalleryData }) {
  const copy = KIND_COPY[data.kind];
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });

  const groups = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of data.items) map.set(item.groupId, item.groupLabel);
    return Array.from(map, ([id, label]) => ({ id, label })).sort((a, b) =>
      a.label.localeCompare(b.label),
    );
  }, [data.items]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return data.items.filter((item) => {
      if (groupFilter !== "ALL" && item.groupId !== groupFilter) return false;
      if (!query) return true;
      return [item.title, item.groupLabel, item.projectTitle, item.guideName, item.meta]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLowerCase().includes(query));
    });
  }, [data.items, groupFilter, search]);

  const selectedIndex = selectedId
    ? filtered.findIndex((item) => item.id === selectedId)
    : -1;
  const selected = selectedIndex >= 0 ? filtered[selectedIndex] : null;

  const updateScrollState = useCallback(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const max = node.scrollWidth - node.clientWidth;
    setScrollState({
      left: node.scrollLeft > 2,
      right: max > 2 && node.scrollLeft < max - 2,
    });
  }, []);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    updateScrollState();
    node.addEventListener("scroll", updateScrollState, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateScrollState);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", updateScrollState);
      observer?.disconnect();
    };
  }, [filtered.length, updateScrollState]);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    node.scrollTo({ left: 0, behavior: "auto" });
    updateScrollState();
  }, [data.kind, groupFilter, search, updateScrollState]);

  function scrollGallery(direction: -1 | 1) {
    const node = scrollerRef.current;
    if (!node) return;
    const step = Math.max(280, Math.round(node.clientWidth * 0.8));
    node.scrollBy({ left: direction * step, behavior: "smooth" });
  }

  useEffect(() => {
    if (!selectedId) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const index = filtered.findIndex((item) => item.id === selectedId);
      if (index < 0 || filtered.length < 2) return;
      const offset = event.key === "ArrowRight" ? 1 : -1;
      const next = (index + offset + filtered.length) % filtered.length;
      setSelectedId(filtered[next].id);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filtered, selectedId]);

  function move(offset: number) {
    if (selectedIndex < 0 || filtered.length < 2) return;
    const next = (selectedIndex + offset + filtered.length) % filtered.length;
    setSelectedId(filtered[next].id);
  }

  const missing =
    data.kind === "CERTIFICATE"
      ? data.summary.missingCertificates
      : data.summary.missingPapers;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{copy.title}</h1>
          <p className="text-sm text-muted-foreground">{copy.description}</p>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link href="/hod/gallery">‹ Gallery overview</Link>
        </Button>
      </div>

      <div className="flex gap-1 border-b">
        {TABS.map((tab) => {
          const active = tab.kind === data.kind;
          const count =
            tab.kind === "CERTIFICATE"
              ? data.summary.certificates
              : data.summary.papers;
          return (
            <Link
              key={tab.kind}
              href={tab.href}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${
                active
                  ? "border-neutral-900 font-medium text-neutral-900"
                  : "border-transparent text-muted-foreground hover:text-neutral-900"
              }`}
            >
              {tab.label}
              <span className="ml-1 text-xs text-muted-foreground">({count})</span>
            </Link>
          );
        })}
      </div>

      {missing > 0 ? (
        <Alert>
          <AlertTitle>Missing uploads</AlertTitle>
          <AlertDescription>
            {missing} {missing === 1 ? copy.missingOne : copy.missingMany}.{" "}
            <Link className="underline underline-offset-2" href="/hod/records">
              Review group records
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by title, group or guide"
            className="pl-8"
            aria-label="Search gallery"
          />
        </div>
        <Select value={groupFilter} onValueChange={setGroupFilter}>
          <SelectTrigger className="w-full sm:w-64" aria-label="Filter by group">
            <SelectValue placeholder="All groups" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All groups</SelectItem>
            {groups.map((group) => (
              <SelectItem key={group.id} value={group.id}>
                {group.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-2">
          <p className="text-sm text-muted-foreground">
            {filtered.length} {filtered.length === 1 ? "file" : "files"}
          </p>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Scroll ${copy.title.toLowerCase()} left`}
            onClick={() => scrollGallery(-1)}
            disabled={!scrollState.left}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Scroll ${copy.title.toLowerCase()} right`}
            onClick={() => scrollGallery(1)}
            disabled={!scrollState.right}
          >
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            {data.items.length === 0
              ? `No ${copy.title.toLowerCase()} have been uploaded yet.`
              : "No files match the current search or group filter."}
          </CardContent>
        </Card>
      ) : (
        <div
          ref={scrollerRef}
          role="region"
          aria-label={`${copy.title} gallery`}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              scrollGallery(-1);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              scrollGallery(1);
            }
          }}
          className="gallery-scroll flex snap-x snap-mandatory gap-4 overflow-x-auto pb-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {filtered.map((item) => (
            <div
              key={item.id}
              className="w-[85vw] max-w-[340px] shrink-0 snap-start sm:w-[300px] lg:w-[320px]"
            >
              <GalleryCard item={item} onOpen={(entry) => setSelectedId(entry.id)} />
            </div>
          ))}
        </div>
      )}

      {selected ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setSelectedId(null);
          }}
        >
          <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="pr-8">{selected.title}</DialogTitle>
              <DialogDescription>
                {selected.groupLabel}
                {selected.projectTitle ? ` · ${selected.projectTitle}` : ""}
                {selected.guideName ? ` · Guide: ${selected.guideName}` : ""}
              </DialogDescription>
            </DialogHeader>

            <div className="overflow-hidden rounded border bg-neutral-100">
              <DialogPreview item={selected} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => move(-1)}
                  disabled={filtered.length < 2}
                >
                  ‹ Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => move(1)}
                  disabled={filtered.length < 2}
                >
                  Next ›
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant="outline">
                  <Link href={`/hod/records/${selected.groupId}`}>View group records</Link>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <a href={selected.fileUrl} download>
                    <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                    Download
                  </a>
                </Button>
                <Button asChild size="sm">
                  <a href={selected.fileUrl} target="_blank" rel="noreferrer">
                    <ExternalLink className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                    Open original
                  </a>
                </Button>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              {selected.meta ? `${selected.meta} · ` : ""}Uploaded {selected.uploadedOn}
            </p>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
