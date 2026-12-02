import { CHAT_TRIAL_MAX_UNIT_PRICE } from "@/lib/manage-chat-trial-offer";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient, dataRow } from "@/lib/booking-contracts";
import { reserveReturn, type ReserveSearch } from "@/lib/consult-navigation";
import { useCommunityLoad } from "@/lib/use-community-load";

export function CounselorTrialEntry({
  counselorId,
  selection,
}: {
  counselorId: string;
  selection?: ReserveSearch;
}) {
  const offer = useCommunityLoad(
    `profile-trial:${counselorId}`,
    true,
    async () => {
      const { data, error } = await bookingClient(supabase)
        .from("tarotists")
        .select("id, chat_trial_price")
        .eq("id", counselorId)
        .eq("is_active", true)
        .maybeSingle();
      if (error) throw new Error("체험 조건 조회 실패");
      const row = dataRow(data);
      if (data === null || (row?.id === counselorId && row.chat_trial_price === null))
        return { price: null };
      const price = row?.chat_trial_price;
      if (
        row?.id !== counselorId ||
        typeof price !== "number" ||
        !Number.isInteger(price) ||
        price <= 0 ||
        price > CHAT_TRIAL_MAX_UNIT_PRICE
      )
        throw new Error("체험 조건 조회 실패");
      return { price };
    },
    false,
  );
  if (offer.loading)
    return (
      <span role="status" className="self-center text-sm">
        체험 접수 여부 확인 중…
      </span>
    );
  if (offer.error)
    return (
      <div className="space-y-1">
        <p role="alert" className="text-sm">
          15분 체험 접수 여부를 확인하지 못했어요.
        </p>
        <Button type="button" variant="outline" onClick={offer.reload}>
          체험 조건 다시 확인
        </Button>
      </div>
    );
  if (!offer.data?.price) return null;
  return (
    <div className="space-y-1">
      <Button asChild variant="outlineGold">
        <a href={reserveReturn({ ...selection, tarotistId: counselorId, service: "chat-trial" })}>
          15분 채팅 체험 예약하기
        </a>
      </Button>
      <p className="text-xs text-muted-foreground">
        시험 예약 · 1인 견적 {offer.data.price.toLocaleString("ko-KR")}원 · 결제 없음
      </p>
    </div>
  );
}
