import Link from "next/link";
import { notFound } from "next/navigation";
import { ReviewSheetScreen } from "@/components/reviews/review-sheet";
import { ReviewTabs } from "@/components/reviews/review-tabs";
import { requireRole } from "@/lib/permissions";
import { getReviewSheet, reviewsOpen } from "@/lib/services/review";
import { ALL_REVIEW_TYPES, REVIEW_TABS } from "@/lib/validation/review";

export const metadata = { title: "Review — Digital BE Log Book" };

/** HOD approve/unlock view of a group's review sheet (F10). */
export default async function HodGroupReviewPage({
  params,
  searchParams,
}: {
  params: { groupId: string; reviewType: string };
  searchParams?: { print?: string };
}) {
  await requireRole("HOD");
  if (!(ALL_REVIEW_TYPES as readonly string[]).includes(params.reviewType)) notFound();

  const sheet = await getReviewSheet(params.groupId, params.reviewType).catch(() => null);
  if (!sheet) notFound();

  const print = searchParams?.print === "1";
  const tabs = REVIEW_TABS[sheet.template.term === "TERM_II" ? "TERM_II" : "TERM_I"];

  return (
    <div className="space-y-3">
      {print ? null : (
        <>
          <Link
            className="print-hide text-sm text-muted-foreground hover:text-neutral-900"
            href="/hod/reviews"
          >
            ‹ Back to review approvals
          </Link>
          <ReviewTabs
            baseHref={`/hod/reviews/${params.groupId}`}
            current={params.reviewType}
            tabs={tabs}
          />
        </>
      )}
      <ReviewSheetScreen
        key={`${sheet.group.id}-${params.reviewType}`}
        groupId={sheet.group.id}
        groupNo={sheet.group.groupNo}
        guideName={sheet.guideName}
        reviewType={params.reviewType}
        title={sheet.template.title}
        formStatus={sheet.form.status}
        remarkAndSuggestions={sheet.form.remarkAndSuggestions}
        submittedByName={sheet.form.submittedByName}
        submittedAt={sheet.form.submittedAt}
        approvedByName={sheet.form.approvedByName}
        approvedAt={sheet.form.approvedAt}
        unlockReason={sheet.form.unlockReason}
        scores={sheet.scores}
        hasDateColumn={sheet.template.hasDateColumn}
        mode="hod"
        editable={reviewsOpen(sheet.group.status)}
        print={print}
        printHref={`/hod/reviews/${params.groupId}/${params.reviewType}?print=1`}
      />
    </div>
  );
}
