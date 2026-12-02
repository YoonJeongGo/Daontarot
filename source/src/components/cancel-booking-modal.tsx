import { CheckCircle2, XCircle, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { CancelActionButton } from "@/components/cancel-action-button";
import type { useCancelBooking } from "@/hooks/use-cancel-booking";

type CancelBooking = ReturnType<typeof useCancelBooking>;

interface CancelBookingModalProps {
  cancel: CancelBooking;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  returnFocus?: () => void;
}

export function CancelBookingModal({
  cancel,
  open,
  onOpenChange,
  returnFocus,
}: CancelBookingModalProps) {
  const { cancelResult, cancelling, cancelPreview, cancelAgree, setCancelAgree } = cancel;

  const isResult = !!cancelResult;
  const isSuccess = cancelResult?.type === "success";
  const isError = cancelResult?.type === "error";

  const result = isSuccess ? cancelResult.result : null;

  // 통일된 닫기 로직: 진행 중에는 닫기 금지, 닫을 때 상태 초기화
  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange?.(true);
      return;
    }
    if (cancelling) return;
    cancel.closeCancelModal();
    onOpenChange?.(false);
  };
  const close = () => handleOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto bg-card border-gold/30"
        onCloseAutoFocus={(event) => {
          if (returnFocus) {
            event.preventDefault();
            returnFocus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-display text-xl">
            {isResult ? (isSuccess ? "예약 취소 완료" : "예약 취소 실패") : "예약 취소 확인"}
          </DialogTitle>
          {cancel.previewBooking && (
            <DialogDescription>
              {cancel.previewBooking.booking_date} {cancel.previewBooking.booking_time.slice(0, 5)}{" "}
              상담
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* 결과 화면 — 성공 */}
          {isSuccess && result && (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
                <CheckCircle2 className="h-6 w-6 text-emerald-400 shrink-0" />
                <div className="text-sm">
                  <p className="font-semibold text-emerald-300">예약이 성공적으로 취소되었습니다</p>
                  <p className="text-muted-foreground mt-0.5">
                    {result.refundPolicy === "full"
                      ? `${result.refundAmount.toLocaleString("ko-KR")}원의 환불 정보가 기록됐습니다. 실제 송금 여부와 일정은 운영자에게 확인해주세요.`
                      : result.refundPolicy === "none"
                        ? "상담 시작 24시간 이내 취소로 환불은 제공되지 않습니다."
                        : result.refundPolicy === "provider_review"
                          ? "결제 상태 확인이 필요합니다. 환불 처리 내역을 확인해 주세요."
                          : "입금 전 취소로 환불 절차는 없습니다."}
                  </p>
                </div>
              </div>
              <div className="rounded-lg border border-gold/20 bg-mystic/10 p-4 text-sm text-muted-foreground space-y-1">
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-gold shrink-0 mt-0.5" />
                  취소 내역은 마이페이지에서 확인할 수 있습니다.
                </p>
              </div>
            </div>
          )}

          {/* 결과 화면 — 실패 */}
          {isError && (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4">
                <XCircle className="h-6 w-6 text-destructive shrink-0" />
                <div className="text-sm">
                  <p className="font-semibold text-destructive">예약 취소에 실패했어요</p>
                  <p className="text-muted-foreground mt-0.5">{cancelResult.message}</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                잠시 후 다시 시도하거나, 문제가 지속되면 관리자에게 문의해주세요.
              </p>
            </div>
          )}

          {/* 확인 화면 — 미리보기 + 정책 + 동의 */}
          {!isResult && (
            <>
              <p className="text-sm text-muted-foreground">
                취소하면 예약이 즉시 종료되며 되돌릴 수 없습니다.
              </p>

              {cancelPreview && (
                <div
                  className={
                    "rounded-lg border p-4 text-sm " +
                    (cancelPreview.kind === "full"
                      ? "border-gold/40 bg-gold/5 text-foreground"
                      : cancelPreview.kind === "none"
                        ? "border-destructive/40 bg-destructive/5 text-foreground"
                        : "border-gold/20 bg-mystic/10 text-muted-foreground")
                  }
                  data-testid="cancel-policy-preview"
                >
                  {cancelPreview.kind === "full" && (
                    <>
                      <div className="font-semibold">입금 확인된 예약</div>
                      <div className="mt-1">
                        결제 금액 <strong>{cancelPreview.amount.toLocaleString("ko-KR")}원</strong>.
                        취소 후 환불 처리 내역을 확인해 주세요.
                      </div>
                    </>
                  )}
                  {cancelPreview.kind === "none" && (
                    <>
                      <div className="font-semibold text-destructive">취소 불가</div>
                      <div className="mt-1">
                        상담 시작까지 24시간 미만 남아 있어 예약을 취소할 수 없습니다.
                      </div>
                    </>
                  )}
                  {cancelPreview.kind === "not_paid" && (
                    <>
                      <div className="font-semibold">입금 전 취소</div>
                      <div className="mt-1">아직 입금이 확인되지 않아 환불 절차는 없습니다.</div>
                    </>
                  )}
                </div>
              )}

              <div className="space-y-2 rounded-lg border border-gold/20 bg-mystic/10 p-4 text-sm text-muted-foreground">
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-gold shrink-0 mt-0.5" />
                  상담 시작 24시간 전까지 예약을 취소할 수 있습니다.
                </p>
                <p className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                  24시간 이내 예약은 취소할 수 없습니다.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id="cancel-agree"
                  checked={cancelAgree}
                  onCheckedChange={(v) => setCancelAgree(v === true)}
                />
                <label htmlFor="cancel-agree" className="text-sm">
                  위 취소 및 환불 정책을 확인했으며 예약 취소에 동의합니다.
                </label>
              </div>
            </>
          )}
        </div>

        {/* 버튼 영역 */}
        <div className="flex justify-end gap-2">
          {isSuccess && (
            <Button variant="gold" onClick={close}>
              확인
            </Button>
          )}

          {isError && (
            <>
              <Button variant="ghost" onClick={close}>
                닫기
              </Button>
              <CancelActionButton
                variant="destructive"
                loading={cancelling}
                onClick={() => void cancel.doCancel()}
              >
                다시 시도
              </CancelActionButton>
            </>
          )}

          {!isResult && (
            <>
              <Button variant="ghost" onClick={close} disabled={cancelling}>
                닫기
              </Button>
              <CancelActionButton
                variant="destructive"
                onClick={() => void cancel.doCancel()}
                disabled={!cancelAgree || cancelling || cancelPreview?.kind === "none"}
                loading={cancelling}
              >
                예약 취소
              </CancelActionButton>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
