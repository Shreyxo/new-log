"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTIVITY_MONTHS, ACTIVITY_MONTH_LABELS, type ActivityMonth } from "@/lib/constants";
import { flushPendingActivityDates } from "@/lib/activity-date-flush";

/**
 * Month tabs for the activity charts (app chrome, outside the paper). Flushes
 * any unsaved date edits before switching months and shows a tab + top bar
 * loader immediately on click. Hidden in print.
 */
export function MonthTabs({
  baseHref,
  current,
}: {
  /** e.g. "/student/activity" or "/guide/activity/<groupId>" — month appended. */
  baseHref: string;
  current: ActivityMonth;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingMonth, setPendingMonth] = useState<ActivityMonth | null>(null);

  useEffect(() => {
    setPendingMonth(null);
  }, [current]);

  const busy = pendingMonth !== null || isPending;

  async function selectMonth(month: ActivityMonth) {
    if (month === current || busy) return;
    setPendingMonth(month);
    try {
      await flushPendingActivityDates();
    } catch {
      // Best-effort flush; navigation still proceeds.
    }
    startTransition(() => {
      router.push(`${baseHref}/${month}`);
    });
  }

  return (
    <nav aria-label="Activity months" className="print-hide relative border-b bg-white">
      {busy ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden bg-neutral-200/70"
        >
          <div className="route-progress-bar h-full bg-neutral-900" />
        </div>
      ) : null}
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
        {(ACTIVITY_MONTHS as readonly ActivityMonth[]).map((month) => {
          const active = month === current;
          const loading = pendingMonth === month;
          return (
            <button
              key={month}
              type="button"
              disabled={busy && !loading}
              onClick={() => void selectMonth(month)}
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
              <span>{ACTIVITY_MONTH_LABELS[month]}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
