import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ReviewSheetScreen } from "@/components/reviews/review-sheet";
import { ReviewTabs } from "@/components/reviews/review-tabs";
import { requireRole } from "@/lib/permissions";
import { getReviewSheet, reviewsOpen } from "@/lib/services/review";
import { ALL_REVIEW_TYPES, REVIEW_TABS } from "@/lib/validation/review";

export const metadata = { title: "Review — Digital BE Log Book" };

/**
 * Guide marking view of a group's review sheet (F10). Only the guide assigned
 * to THIS group may open (and write) it; the service re-checks on every save.
 */
export default async function GuideGroupReviewPage({
  params,
  searchParams,
}: {
  params: { groupId: string; reviewType: string };
  searchParams?: { print?: string };
}) {
  const user = await requireRole(["GUIDE", "HOD"]);
  if (!(ALL_REVIEW_TYPES as readonly string[]).includes(params.reviewType)) notFound();

  const sheet = await getReviewSheet(params.groupId, params.reviewType).catch(() => null);
  if (!sheet) notFound();
  if (sheet.group.guideId !== user.id) redirect("/guide/reviews");

  const print = searchParams?.print === "1";
  const tabs = REVIEW_TABS[sheet.template.term === "TERM_II" ? "TERM_II" : "TERM_I"];

  return (
    <div className="min-h-screen bg-neutral-100">
      {print ? null : (
        <>
          <div className="print-hide border-b bg-white px-4 py-2 text-sm">
            <Link className="text-muted-foreground hover:text-neutral-900" href="/guide/reviews">
              ‹ Back to reviews
            </Link>
          </div>
          <ReviewTabs
            baseHref={`/guide/reviews/${params.groupId}`}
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
        mode="guide"
        editable={reviewsOpen(sheet.group.status)}
        print={print}
        printHref={`/guide/reviews/${params.groupId}/${params.reviewType}?print=1`}
      />
    </div>
  );
}
