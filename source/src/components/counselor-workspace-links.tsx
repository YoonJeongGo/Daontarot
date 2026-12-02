import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { getCounselorWorkspaceAccessFn } from "@/lib/counselor-bookings.functions";
import { useCommunityLoad } from "@/lib/use-community-load";
import { Button } from "@/components/ui/button";

export function CounselorWorkspaceLinks() {
  const { user, loading } = useAuth();
  const load = useServerFn(getCounselorWorkspaceAccessFn);
  const context = useCommunityLoad(
    `workspace-links:${user?.id ?? "guest"}`,
    !!user && !loading,
    async () => {
      const access = await load();
      if (access.actorId !== user?.id) throw Error("계정이 변경되었습니다.");
      return access;
    },
  );
  if (!context.data?.ownsProfile) return null;
  return (
    <section aria-label="상담사 전용 메뉴" className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">상담사 업무</h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="outlineGold" asChild>
          <Link to="/counselor-bookings">담당 예약 내역</Link>
        </Button>
        {context.data.hasActiveProfile && (
          <>
            <Button variant="outlineGold" asChild>
              <Link to="/counselor-guide">업무 안내</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/tarotist-availability">일정 관리</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselor-profile">소개 관리</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselor-news">소식 관리</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/messages">고객 문의</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/tarotist-availability" search={{ view: "reviews" }}>
                담당 후기와 답글
              </Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselor-alerts">휴가·알림 관리</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/counselor-trial-deals">시험 특가 관리</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/settlements">상담 명세</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/question-requests">질문 의뢰</Link>
            </Button>
            <Button variant="outlineGold" asChild>
              <Link to="/audio-notes">음성 노트</Link>
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
