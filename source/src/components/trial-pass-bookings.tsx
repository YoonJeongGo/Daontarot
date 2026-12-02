import { useState } from "react";
import { applyTrialConsultPassFn, trialConsultPassUsageFn } from "@/lib/benefits.functions";
import { safeBenefitReadError } from "@/lib/benefits";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState } from "./support-ui";

export function TrialPassBookings({ actorId, passId }: { actorId: string; passId: string }) {
  const [open, setOpen] = useState(false);
  const usage = useCommunityLoad(
    `trial-pass-usage:${actorId}:${passId}`,
    open,
    () => trialConsultPassUsageFn({ data: { id: passId, expectedActorId: actorId } }),
    true,
    false,
    safeBenefitReadError,
  );
  const apply = useSupportMutation(actorId);
  const currentUse = usage.data?.history.find((item) => !item.returnedAt);
  return (
    <div className="space-y-2">
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        교환한 상담권 보기
      </Button>
      {open && (
        <section aria-label="상담권 사용 내역" className="space-y-3">
          <SupportLoadState {...usage} />
          {usage.data && (
            <>
              <p>{currentUse ? "시험 예약에 사용 중" : "사용 가능한 상담권"}</p>
              {usage.data.history.map((item) => (
                <p key={item.bookingId}>
                  {item.date} {item.time} ·{" "}
                  {item.returnedAt ? "예약 취소로 상담권 반환" : "상담권 사용"}
                </p>
              ))}
              {!currentUse &&
                (usage.data.eligible.length ? (
                  <>
                    <p>사용할 시험 예약을 선택하세요. 시험 예약이 취소되면 상담권이 돌아옵니다.</p>
                    {usage.data.eligible.map((booking) => (
                      <Button
                        key={booking.bookingId}
                        disabled={apply.pending}
                        onClick={() => {
                          const payload = {
                            id: passId,
                            bookingId: booking.bookingId,
                            expectedActorId: actorId,
                          };
                          void apply.run(
                            "trial-consult-pass-apply",
                            payload,
                            (requestId) =>
                              applyTrialConsultPassFn({ data: { ...payload, requestId } }),
                            usage.reload,
                          );
                        }}
                      >
                        {booking.date} {booking.time} 시험 예약에 사용
                      </Button>
                    ))}
                  </>
                ) : (
                  <p>상담권을 사용할 수 있는 시험 예약이 없어요.</p>
                ))}
            </>
          )}
          <SupportFeedback {...apply} />
          {apply.error && (
            <Button variant="outline" onClick={usage.reload}>
              사용 내역 다시 확인
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
