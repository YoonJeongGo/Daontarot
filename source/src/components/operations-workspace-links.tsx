import { Link } from "@tanstack/react-router";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { Button } from "@/components/ui/button";

export function OperationsWorkspaceLinks() {
  const access = useAdminAccess();
  if (!access.sessionVerified || (!access.isAdmin && !access.can("ops.view"))) return null;
  return (
    <section aria-label="운영 업무" className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">운영 업무</h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <Link to="/ops/dashboard">운영 현황</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link to="/admin/link-reports">링크 신고 관리</Link>
        </Button>
        {access.isAdmin && (
          <>
            <Button variant="outline" asChild>
              <Link to="/admin">관리자</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/content">놀이터 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/benefits">혜택 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/benefit-gifts">선물 이력</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/videos">영상 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/counselor-alerts">휴가·알림 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/counselor-trial-deals">시험 특가 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/settlements">명세 검토</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/question-requests">질문 의뢰 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/publication">상담사 공개</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/community">커뮤니티 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/questions">Q&A 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/intent-moderation">전망·소원 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/news">소식 관리</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/onboarding">입점 심사</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/admin/account-requests">탈퇴 요청</Link>
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
