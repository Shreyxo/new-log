"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export type ReviewTabItem = { reviewType: string; label: string };

/**
 * Review sheet tabs (app chrome, outside the paper). Shows an immediate
 * inline spinner and top progress bar when switching between reviews.
 */
export function ReviewTabs({
  baseHref,
  current,
  tabs,
}: {
  baseHref: string;
  current: string;
  tabs: ReviewTabItem[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingType, setPendingType] = useState<string | null>(null);

  useEffect(() => {
    setPendingType(null);
  }, [current]);

  const busy = pendingType !== null || isPending;

  function selectReview(reviewType: string) {
    if (reviewType === current || busy) return;
    setPendingType(reviewType);
    startTransition(() => {
      router.push(`${baseHref}/${reviewType}`);
    });
  }

  return (
    <nav aria-label="Reviews" className="print-hide relative border-b bg-white">
      {busy ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden bg-neutral-200/70"
        >
          <div className="route-progress-bar h-full bg-neutral-900" />
        </div>
      ) : null}
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
        {tabs.map((tab) => {
          const active = tab.reviewType === current;
          const loading = pendingType === tab.reviewType;
          return (
            <button
              key={tab.reviewType}
              type="button"
              disabled={busy && !loading}
              onClick={() => selectReview(tab.reviewType)}
              aria-current={active ? "page" : undefined}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
                active || loading
                  ? "border-neutral-900 font-medium text-neutral-900"
                  : "border-transparent text-muted-foreground hover:text-neutral-900"
              } ${busy && !loading ? "opacity-60" : ""}`}
            >
              {loading ? (
                <span
                  aria-hidden
                  className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-900"
                />
              ) : null}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
