import Link from "next/link";
import { redirect } from "next/navigation";
import { ReviewSheetScreen } from "@/components/reviews/review-sheet";
import { ReviewTabs } from "@/components/reviews/review-tabs";
import { requireRole } from "@/lib/permissions";
import { getReviewSheet, getStudentReviewGroupId, reviewsOpen } from "@/lib/services/review";
import { ALL_REVIEW_TYPES, REVIEW_TABS } from "@/lib/validation/review";

export const metadata = { title: "Review — Digital BE Log Book" };

/** Student read-only view of one Term-I review sheet (F10). */
export default async function StudentReviewPage({
  params,
  searchParams,
}: {
  params: { reviewType: string };
  searchParams?: { print?: string };
}) {
  const user = await requireRole("STUDENT");
  if (!(ALL_REVIEW_TYPES as readonly string[]).includes(params.reviewType)) {
    redirect("/student/reviews");
  }

  const groupId = await getStudentReviewGroupId(user.id);
  if (!groupId) redirect("/student/group");

  const sheet = await getReviewSheet(groupId, params.reviewType);
  const print = searchParams?.print === "1";
  const tabs = REVIEW_TABS[sheet.template.term === "TERM_II" ? "TERM_II" : "TERM_I"];

  return (
    <div>
      {print ? null : (
        <>
          <div className="print-hide border-b bg-white px-4 py-2 text-sm">
            <Link className="text-muted-foreground hover:text-neutral-900" href="/student/reviews">
              ‹ Back to reviews
            </Link>
          </div>
          <ReviewTabs baseHref="/student/reviews" current={params.reviewType} tabs={tabs} />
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
        mode="student"
        editable={reviewsOpen(sheet.group.status)}
        print={print}
        printHref={`/student/reviews/${params.reviewType}?print=1`}
      />
    </div>
  );
}
