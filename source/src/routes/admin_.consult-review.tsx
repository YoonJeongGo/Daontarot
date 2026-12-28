import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { useAuth } from "@/lib/auth";
import { ConsultReview } from "@/components/consult-review";

export const Route = createFileRoute("/admin_/consult-review")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "실시간 상담 관리 · 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: ConsultReviewPage,
});

function ConsultReviewPage() {
  const { user, loading } = useAuth();
  const access = useAdminAccess();
  const ready = !loading && !access.loading;
  const allowed = !!user && user.id === access.userId && access.sessionVerified && access.isAdmin;
  useAccessAudit({
    ready,
    path: "/admin/consult-review",
    surface: "admin",
    allowed,
    reason: !user ? "signed_out" : allowed ? null : "not_admin",
  });
  return (
    <main className="container mx-auto max-w-4xl space-y-5 px-4 pb-20 pt-6 sm:pt-10">
      <Link to="/admin" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ChevronLeft className="size-4" />
        관리자 홈
      </Link>
      <h1 className="font-display text-2xl font-semibold sm:text-3xl">실시간 상담 관리</h1>
      {!ready ? (
        <p role="status">관리자 권한을 확인하고 있어요.</p>
      ) : allowed ? (
        <ConsultReview key={user.id} actor={user.id} />
      ) : (
        <p role="alert">관리자만 이 화면을 사용할 수 있어요.</p>
      )}
    </main>
  );
}
