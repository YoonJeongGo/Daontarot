import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { reviewSummary } from "@/lib/consult-moderation";
import { useCommunityLoad } from "@/lib/use-community-load";

export function ReviewShortcut({ actor }: { actor: string }) {
  const { data, loading } = useCommunityLoad(actor, true, () => reviewSummary(actor), true, true);
  return (
    <Link
      to="/admin/consult-review"
      className="flex w-full items-center justify-between gap-3 rounded-xl border border-gold/30 bg-gold/5 p-4 hover:border-gold"
    >
      <div className="space-y-1">
        <div className="font-semibold text-gold">실시간 상담 관리 · 환불과 차단·제재</div>
        <p className="text-sm">
          {data
            ? `입금 후 미입장 ${data.teacherAbsent + data.bothAbsent}건 · 송금 대기 ${data.pending}건 · 수락 대기 만료 ${data.unanswered}건`
            : loading
              ? "검토할 상담을 확인하는 중…"
              : "검토 현황을 다시 확인해 주세요."}
        </p>
      </div>
      <ChevronRight className="size-5 shrink-0" />
    </Link>
  );
}
