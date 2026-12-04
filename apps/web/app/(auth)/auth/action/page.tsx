import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AuthActionView } from "@/components/auth/auth-action-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Account action — Digital BE Log Book" };

export default function AuthActionPage({
  searchParams,
}: {
  searchParams?: { mode?: string; oobCode?: string };
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account verification &amp; recovery</CardTitle>
        <CardDescription>Complete your email verification or password reset request.</CardDescription>
      </CardHeader>
      <CardContent>
        <AuthActionView mode={searchParams?.mode} oobCode={searchParams?.oobCode} />
      </CardContent>
    </Card>
  );
}
