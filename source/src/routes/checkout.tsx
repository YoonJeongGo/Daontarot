import {
  acceptReport,
  canSubmitReport,
  depositReportInput,
  depositReview,
  refundLabel,
  paidBooking,
} from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { useDepositRefresh } from "@/hooks/use-deposit-refresh";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { safeActionError } from "@/lib/action-error";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  Sparkles,
  Copy,
  CheckCircle2,
  Landmark,
  Loader2,
  Clock,
  Calendar,
  ArrowRight,
  Smartphone,
  QrCode,
  Hourglass,
  XCircle,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { PaymentSandboxPanel } from "@/components/payment-sandbox-panel";
import { REFUND_TIMING_NOTICE } from "@/lib/refund-notice";
import { BookingPolicyActions } from "@/components/booking-policy-actions";
import { CancelBookingModal } from "@/components/cancel-booking-modal";
import { CancelActionButton } from "@/components/cancel-action-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { QRCodeSVG } from "qrcode.react";
import { CheckoutSchedule } from "@/components/checkout-schedule";
import {
  loadCheckout,
  subscribeToBooking,
  checkoutCancelFields,
  type CheckoutBooking as Booking,
  type PaymentSettings,
} from "@/lib/checkout-data";
import { useCheckoutStatus } from "@/hooks/use-checkout-status";
import { withinCancellationWindow } from "@/lib/booking-cancellation";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { useServerFn } from "@tanstack/react-start";
import { CheckoutProfile } from "@/components/checkout-profile";
import { reportPaymentFn } from "@/lib/report-payment.functions";
import { useCancelBooking } from "@/hooks/use-cancel-booking";
import { useCheckoutProfile } from "@/hooks/use-checkout-profile";
import { parseConsultSearch } from "@/lib/consult-navigation";

const searchSchema = z.object({
  bookingId: z.string().uuid().optional(),
  // booking-change 에서 재예약 결제가 필요해 /checkout 으로 되돌린 경우
  // 결제 완료 후 사용자를 /consult 로 돌려보내기 위한 플래그.
  reschedule: z.boolean().optional(),
});

export const Route = createFileRoute("/checkout")({
  validateSearch: searchSchema,
  head: () => ({
    meta: [
      { title: "입금 안내 — 다온신타로" },
      {
        name: "description",
        content: "예약 확정을 위한 입금 안내. 계좌이체 또는 토스 송금으로 결제하세요.",
      },
    ],
  }),
  component: () => <CheckoutPage />,
});

// Named export so tests can mount the page component without a live router.
export function CheckoutPage() {
  const { user } = useAuth();
  const { bookingId } = Route.useSearch();
  // A different account or booking must not inherit private data or in-flight
  // actions. Refreshing the same account's token preserves the mounted draft.
  return <CheckoutContent key={`${user?.id ?? "anonymous"}:${bookingId ?? "none"}`} />;
}

function CheckoutContent() {
  const [showSandbox, setShowSandbox] = useState(false);
  const [showPolicy, setShowPolicy] = useState(false);
  const [sandboxSelected, setSandboxSelected] = useState(false);
  const { bookingId, reschedule } = Route.useSearch();
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [booking, setBooking] = useState<Booking | null>(null);
  useDepositRefresh(userId, booking, setBooking);
  const { paymentStage, overdue } = useCheckoutStatus(booking);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [depositor, setDepositor] = useState("");
  const [memo, setMemo] = useState("");
  const [saving, setSaving] = useState(false);
  const [showQR, setShowQR] = useState<null | "toss" | "kakao">(null);

  const profile = useCheckoutProfile(userId);
  const callReportPayment = useServerFn(reportPaymentFn);

  // 모바일 환경 감지 — 딥링크는 모바일에서만 동작합니다.
  const isMobile =
    typeof navigator !== "undefined" && /android|iphone|ipad|ipod/i.test(navigator.userAgent);

  useEffect(() => {
    if (!authLoading && !userId) {
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
    }
  }, [authLoading, userId, navigate]);

  useEffect(() => {
    if (!userId || !bookingId) {
      setLoading(false);
      return;
    }
    const load = async () => {
      const { booking: row, settings } = await loadCheckout(bookingId, userId);
      if (!active.current) return;
      if (row) {
        setBooking(row);
        setDepositor(row.depositor_name ?? "");
        setMemo(row.deposit_note ?? "");
      }
      if (settings) setSettings(settings);
      setLoading(false);
    };
    load();
  }, [userId, bookingId]);

  // 결제-예약 실시간 동기화: 관리자가 입금을 확인하거나(`status: confirmed`)
  // 다른 디바이스에서 입금 보고가 들어오면 즉시 UI에 반영합니다.
  useEffect(() => {
    if (!userId || !bookingId) return;
    return subscribeToBooking("booking", bookingId, (next) => {
      if (!active.current) return;
      if (!next) return;
      setBooking((prev) => (prev ? ({ ...prev, ...next } as Booking) : prev));
      if (next.status === "confirmed" && paidBooking({ ...next, status: next.status })) {
        toast.success("입금이 확인되어 예약이 확정되었습니다.");
      } else if (next.status === "cancelled") {
        toast.error("예약이 취소되었습니다.");
      }
    });
  }, [userId, bookingId]);

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      if (!active.current) return;
      toast.success(`${label} 복사 완료`);
    } catch {
      if (!active.current) return;
      toast.error("복사에 실패했어요");
    }
  };

  // 토스/카카오페이 송금 페이지로 연결되는 범용 모바일 딥링크.
  // 사용자가 앱 내에서 직접 계좌번호를 붙여넣기 할 수 있도록 클립보드에도 복사합니다.
  const TOSS_URL = "supertoss://send";
  const KAKAO_URL = "kakaotalk://kakaopay/home";

  const handlePayApp = async (provider: "toss" | "kakao") => {
    if (!settings) return;
    // 1) 계좌번호를 클립보드에 자동 복사
    try {
      await navigator.clipboard.writeText(settings.account_number);
      if (!active.current) return;
      toast.success("계좌번호가 복사되었습니다. 송금 화면에 붙여넣어 주세요.");
    } catch {
      if (!active.current) return;
      toast.error("계좌번호 복사에 실패했어요. 직접 복사해주세요.");
    }

    if (isMobile) {
      // 2) 모바일이면 앱 딥링크 실행
      window.location.href = provider === "toss" ? TOSS_URL : KAKAO_URL;
    } else {
      // 3) 데스크톱이면 QR 코드 표시
      setShowQR(provider);
    }
  };

  const saveDepositor = async () => {
    if (!booking || saving || !canSubmitReport(booking)) return;
    const report = depositReportInput(depositor, memo);
    if ("error" in report) {
      toast.error(report.error);
      return;
    }
    const contact = profile.validatedContact();
    if (!contact) return;
    setSaving(true);
    // Verify the owner's profile before any deposit report can be made.
    const verified = await profile.verifyForReport(contact);
    if (!active.current) return;
    if (!verified) {
      setSaving(false);
      return;
    }
    let res;
    try {
      // 서버에서 입력 + 프로필을 한 번 더 검증한 뒤 bookings를 갱신합니다.
      res = await callReportPayment({
        data: {
          bookingId: booking.id,
          ...report,
        },
      });
    } catch (err) {
      if (!active.current) return;
      setSaving(false);
      // A lost response does not establish that the report was not stored.
      // Keep the current booking and input so the user can check its state.
      toast.error(
        safeActionError(
          err,
          "입금 보고 결과를 확인하지 못했어요. 예약 내역을 새로고침해 확인해 주세요.",
        ),
      );
      return;
    }
    if (!active.current) return;
    setSaving(false);
    setBooking((prev) => acceptReport(prev, res));
    if (!res.paidAt) {
      toast.success("입금 보고가 접수됐어요. 운영자가 확인할 때까지 다시 이체하지 마세요.");
      return;
    }
    const rescheduleFlow = reschedule === true;
    toast.success(
      rescheduleFlow ? "재예약이 확정되었습니다." : "입금이 확인되어 예약이 확정되었습니다.",
    );
    if (rescheduleFlow) {
      navigate({
        to: "/consult",
        search: booking.tarotist_id ? { tarotistId: booking.tarotist_id } : {},
      });
    } else {
      navigate({ to: "/mypage" });
    }
  };

  const cancel = useCancelBooking({
    analyticsSource: "checkout",
    refetchSelect: checkoutCancelFields,
    onOptimisticUpdate: (_id, result) => {
      if (!active.current || !booking) return;
      setBooking({
        ...booking,
        status: "cancelled",
        refund_amount: result.refundAmount,
        refund_policy_applied: result.refundPolicy,
        cancelled_at: result.cancelledAt,
      });
    },
    onAfterRefetch: (_id, fresh) => {
      if (active.current && fresh) setBooking(fresh as Booking);
    },
    onNavigateAfterUnpaidCancel: () => {
      if (!active.current) return;
      navigate({
        to: "/consult",
        search: booking?.tarotist_id ? { tarotistId: booking.tarotist_id } : {},
      });
    },
  });

  const formatDate = (d: string) => {
    const dt = new Date(d);
    const days = ["일", "월", "화", "수", "목", "금", "토"];
    return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
  };

  // 실제 수취 확인 여부에 따라 환불 상태를 표시합니다.
  const wasPaid = !!booking?.paid_at || !!(booking && refundLabel(booking));
  // 단계 인디케이터에 사용할 활성 인덱스
  // 0: 입금 대기, 1: 입금 확인 중, 2: 예약 확정
  const activeStepIndex = paymentStage === "confirmed" ? 2 : paymentStage === "verifying" ? 1 : 0;

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!bookingId || !booking) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="flex-1 flex items-center justify-center px-4 py-16">
          <div className="text-center max-w-md">
            <h1 className="font-display text-2xl font-semibold mb-3">
              예약 정보를 찾을 수 없습니다
            </h1>
            <p className="text-muted-foreground mb-6">타로 예약을 먼저 진행해주세요.</p>
            <Button variant="gold" asChild>
              <Link to="/consult">타로 예약하기</Link>
            </Button>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (overdue) {
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto max-w-xl space-y-5 px-4 py-10">
          <h1 className="text-2xl">입금 보고 기한이 지났어요</h1>
          <p>이미 이체했다면 다시 보내지 말고 고객센터에 입금 내역을 알려 주세요.</p>
          <Button asChild variant="outline">
            <Link to="/support" search={{ topic: "booking" }}>
              고객센터 문의
            </Link>
          </Button>
          <Button asChild variant="ghost">
            <Link to="/mypage">내 예약 확인</Link>
          </Button>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (booking.is_instant)
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto max-w-xl space-y-5 px-4 py-10">
          <h1 className="text-2xl">실시간 상담</h1>
          {paymentStage === "verifying" ? (
            <DepositReviewNotice flagged={!!booking.deposit_flagged_at} />
          ) : paymentStage === "awaiting_deposit" ? (
            <Button variant="gold" asChild>
              <Link to="/payments/checkout" search={{ bookingId: booking.id }}>
                입금 안내 · 보고
              </Link>
            </Button>
          ) : (
            paymentStage === "confirmed" && (
              <ConsultRoomLink bookingId={booking.id} archived={booking.status === "completed"} />
            )
          )}
          <Button asChild variant="outline">
            <Link to="/instant">신청 현황 보기</Link>
          </Button>
        </main>
      </div>
    );

  if (sandboxSelected || (booking.payment_environment && booking.payment_environment !== "live")) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl space-y-5">
          <PaymentSandboxPanel key={booking.id} bookingId={booking.id} />
          <BookingPolicyActions key={`policy-${booking.id}`} bookingId={booking.id} />
          <Button variant="outline" asChild>
            <Link to="/mypage">예약 조회·취소로 이동</Link>
          </Button>
        </main>
        <SiteFooter />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl">
        {paymentStage !== "verifying" && (
          <div className="mb-5 space-y-3">
            <Button variant="outline" onClick={() => setShowPolicy((v) => !v)}>
              상담 시간·인원 변경의 차액 검토 {showPolicy ? "닫기" : "열기"}
            </Button>
            {showPolicy && (
              <BookingPolicyActions key={`policy-${booking.id}`} bookingId={booking.id} />
            )}
          </div>
        )}
        {import.meta.env.DEV && paymentStage === "awaiting_deposit" && (
          <div className="mb-5 space-y-3">
            <Button variant="outline" onClick={() => setShowSandbox((v) => !v)}>
              격리 결제 테스트 {showSandbox ? "닫기" : "열기"}
            </Button>
            {showSandbox && (
              <PaymentSandboxPanel
                key={booking.id}
                bookingId={booking.id}
                onOrderCreated={() => setSandboxSelected(true)}
              />
            )}
          </div>
        )}
        <div className="text-center mb-10">
          <p className="text-xs tracking-[0.3em] text-gold mb-3">PAYMENT</p>
          <h1 className="font-display text-4xl font-semibold mb-3">입금 안내</h1>
          <p className="text-muted-foreground">
            입금 보고 후 운영자가 실제 입금을 확인하면 예약이 확정됩니다. 이미 이체했다면 다시
            보내지 마세요.
          </p>
        </div>

        {/* 결제 진행 단계 인디케이터 — 취소 상태에서는 별도 트랙을 노출 */}
        <ol
          aria-label="결제 진행 단계"
          className="mb-6 flex items-center justify-between gap-2 rounded-2xl border border-border/60 bg-card/40 p-4"
        >
          {(paymentStage === "cancelled"
            ? ([
                { label: "예약 접수", done: true },
                {
                  label: wasPaid ? "환불 정보 기록" : "예약 취소",
                  done: true,
                  tone: "destructive" as const,
                },
                {
                  label:
                    booking.payment_status === "refunded"
                      ? "환불 완료"
                      : wasPaid
                        ? "송금 확인 필요"
                        : "종료",
                  done: false,
                  tone: "destructive" as const,
                },
              ] as const)
            : ([
                { label: "입금 대기", done: activeStepIndex >= 0 },
                { label: "입금 보고", done: activeStepIndex >= 1 },
                { label: "예약 확정", done: activeStepIndex >= 2 },
              ] as const)
          ).map((step, idx, arr) => {
            const isActive = paymentStage === "cancelled" ? idx === 1 : idx === activeStepIndex;
            const destructive =
              paymentStage === "cancelled" && "tone" in step && step.tone === "destructive";
            return (
              <li
                key={`${step.label}-${idx}`}
                className="flex flex-1 items-center gap-2"
                aria-current={isActive ? "step" : undefined}
              >
                <span
                  className={cn(
                    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold",
                    destructive
                      ? step.done
                        ? "border-destructive bg-destructive/20 text-destructive"
                        : "border-destructive/40 text-destructive/60"
                      : step.done
                        ? "border-gold bg-gold/20 text-gold"
                        : "border-border text-muted-foreground",
                  )}
                >
                  {idx + 1}
                </span>
                <span
                  className={cn(
                    "text-xs sm:text-sm font-medium truncate",
                    isActive
                      ? destructive
                        ? "text-destructive"
                        : "text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {step.label}
                </span>
                {idx < arr.length - 1 && (
                  <span
                    aria-hidden
                    className={cn(
                      "hidden sm:block h-px flex-1 ml-1",
                      step.done ? (destructive ? "bg-destructive/40" : "bg-gold/40") : "bg-border",
                    )}
                  />
                )}
              </li>
            );
          })}
        </ol>

        {/* 결제 진행 상태 배너 */}
        {paymentStage !== "awaiting_deposit" && (
          <section
            className={`rounded-2xl border p-5 mb-6 flex items-start gap-3 ${
              paymentStage === "confirmed"
                ? "border-gold/40 bg-gold/10"
                : paymentStage === "cancelled"
                  ? "border-destructive/40 bg-destructive/10"
                  : "border-blue-500/40 bg-blue-500/10"
            }`}
          >
            {paymentStage === "confirmed" ? (
              <CheckCircle2 className="h-5 w-5 text-gold mt-0.5 shrink-0" />
            ) : paymentStage === "cancelled" ? (
              <XCircle className="h-5 w-5 text-destructive mt-0.5 shrink-0" />
            ) : (
              <Hourglass className="h-5 w-5 text-blue-300 mt-0.5 shrink-0" />
            )}
            <div className="text-sm">
              <p className="font-semibold mb-1">
                {paymentStage === "confirmed"
                  ? "결제 확정 완료"
                  : paymentStage === "cancelled"
                    ? "취소된 예약입니다"
                    : (depositReview(booking) ?? "결제 상태 확인 중")}
              </p>
              {paymentStage === "verifying" ? (
                <DepositReviewNotice flagged={!!booking.deposit_flagged_at} />
              ) : (
                <p className="text-muted-foreground">
                  {paymentStage === "confirmed"
                    ? "입금이 확인되어 예약이 확정되었습니다. 마이페이지에서 일정을 확인하세요."
                    : refundLabel(booking)
                      ? `${refundLabel(booking)} · ${(booking.refund_amount ?? 0).toLocaleString("ko-KR")}원`
                      : wasPaid
                        ? "이 예약은 취소되었습니다. 환불 정보와 실제 송금 여부를 확인해주세요."
                        : "이 예약은 취소되어 더 이상 결제를 진행할 수 없습니다."}
                </p>
              )}
              {paymentStage === "confirmed" && (
                <ul className="mt-3 space-y-1 text-xs text-muted-foreground list-disc list-inside">
                  <li>
                    예약 상태는 마이페이지에서 확인할 수 있습니다. 외부 알림 수신 여부와는
                    별개입니다.
                  </li>
                  <li>상담 시작 10분 전까지 입장 준비를 마쳐주세요.</li>
                  <li>일정 변경/취소는 마이페이지에서 상담 24시간 전까지 가능합니다.</li>
                  <li>
                    문의가 있으시면 카카오톡 채널 <span className="text-gold">@다온신타로</span>로
                    연락해주세요.
                  </li>
                </ul>
              )}
              {paymentStage === "cancelled" && (
                <ul className="mt-3 space-y-1 text-xs text-muted-foreground list-disc list-inside">
                  {wasPaid ? (
                    <>
                      {booking.payment_status !== "refunded" && <li>{REFUND_TIMING_NOTICE}</li>}
                      <li>
                        환불 계좌 안내가 필요하시면 카카오톡 채널{" "}
                        <span className="text-gold">@다온신타로</span>로 연락해주세요.
                      </li>
                    </>
                  ) : (
                    <li>
                      {booking.deposit_reported_at ? (
                        <DepositReviewNotice cancelled flagged={!!booking.deposit_flagged_at} />
                      ) : (
                        "입금 전 단계에서 취소되어 추가 환불 절차는 없습니다."
                      )}
                    </li>
                  )}
                  <li>새 일정으로 다시 예약하시려면 아래 ‘새로 예약하기’ 버튼을 이용해주세요.</li>
                </ul>
              )}
            </div>
          </section>
        )}

        {/* 예약 요약 */}
        <section className="rounded-2xl border border-gold/30 bg-card/60 backdrop-blur-sm p-6 shadow-mystic mb-6">
          <h2 className="font-display text-lg font-semibold mb-4">예약 정보</h2>
          <div className="grid sm:grid-cols-2 gap-3 text-sm">
            <div className="flex justify-between sm:block">
              <span className="text-muted-foreground">타로 선생님</span>
              <p className="sm:mt-1 font-medium">
                {booking.tarotists?.name} ({booking.tarotists?.title})
              </p>
            </div>
            <div className="flex justify-between sm:block">
              <span className="text-muted-foreground">일정</span>
              <p className="sm:mt-1 font-medium flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-gold" />
                {formatDate(booking.booking_date)}
                <Clock className="h-3.5 w-3.5 text-gold ml-2" />
                {booking.booking_time.slice(0, 5)}
              </p>
            </div>
            <div className="flex justify-between sm:block">
              <span className="text-muted-foreground">인원</span>
              <p className="sm:mt-1 font-medium">{booking.party_size}명</p>
            </div>
            <div className="flex justify-between sm:block">
              <span className="text-muted-foreground">상담 시간</span>
              <p className="sm:mt-1 font-medium">{booking.duration_min}분</p>
            </div>
          </div>

          <CheckoutSchedule
            booking={booking}
            userId={userId}
            canEdit={paymentStage === "awaiting_deposit"}
            onSaved={(saved) =>
              setBooking((prev) => (prev && prev.id === booking.id ? { ...prev, ...saved } : prev))
            }
          />

          <div className="border-t border-border/50 mt-4 pt-4 flex items-center justify-between">
            <span className="text-sm text-muted-foreground">결제 금액</span>
            <span className="font-display text-2xl font-semibold text-gold">
              {booking.price.toLocaleString()}원
            </span>
          </div>
        </section>

        {/* 계좌 안내 */}
        {paymentStage !== "awaiting_deposit" ? null : settings ? (
          <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-6">
            <h2 className="font-display text-lg font-semibold mb-4 flex items-center gap-2">
              <Landmark className="h-5 w-5 text-gold" />
              입금 계좌
            </h2>
            <div className="space-y-3">
              <div className="rounded-xl border border-border bg-secondary/20 p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">은행 / 예금주</p>
                  <p className="font-medium truncate">
                    {settings.bank_name} · {settings.account_holder}
                  </p>
                </div>
              </div>
              <div className="rounded-xl border border-gold/30 bg-gold/5 p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">계좌번호</p>
                  <p className="font-display text-lg font-semibold tracking-wide truncate">
                    {settings.account_number}
                  </p>
                </div>
                <Button
                  variant="outlineGold"
                  size="sm"
                  onClick={() => copy(settings.account_number, "계좌번호")}
                >
                  <Copy className="h-3.5 w-3.5" />
                  복사
                </Button>
              </div>

              {settings.instructions && (
                <div className="rounded-xl border border-dashed border-gold/30 p-4 text-sm text-muted-foreground whitespace-pre-line">
                  {settings.instructions}
                </div>
              )}
            </div>
          </section>
        ) : (
          <section className="rounded-2xl border border-dashed border-gold/30 p-6 mb-6 text-center text-muted-foreground">
            결제 계좌가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.
          </section>
        )}

        {/* 프로필(이름·연락처) 입력 — 취소된 예약에서는 노출하지 않습니다. */}
        {paymentStage === "awaiting_deposit" && (
          <CheckoutProfile
            form={profile.form}
            onSaved={(name) => setDepositor((prev) => (prev.trim() ? prev : name))}
          />
        )}

        {/* 입금자명 등록 */}
        <section
          data-testid="checkout-depositor-section"
          className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6"
        >
          <h2 className="font-display text-lg font-semibold mb-2">입금자명 등록</h2>
          <p className="text-sm text-muted-foreground mb-4">
            입금하신 통장 표기 이름을 정확히 입력해주세요. 관리자가 이 이름으로 입금 내역을
            확인합니다.
          </p>
          <div className="space-y-3">
            <div>
              <Label htmlFor="depositor">입금자명</Label>
              <Input
                id="depositor"
                value={depositor}
                onChange={(e) => setDepositor(e.target.value)}
                placeholder="예: 홍길동"
                maxLength={30}
                disabled={paymentStage !== "awaiting_deposit"}
                className="mt-1.5"
              />
            </div>
            <div>
              <Label htmlFor="memo">입금 메모 (선택)</Label>
              <Textarea
                id="memo"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="입금 시각, 분할 입금 등 전달사항이 있다면 적어주세요"
                maxLength={500}
                disabled={paymentStage !== "awaiting_deposit"}
                className="mt-1.5 min-h-[90px]"
              />
              <p className="mt-1 text-xs text-muted-foreground text-right">{memo.length}/500</p>
            </div>
            <Button
              variant="hero"
              size="lg"
              className="w-full"
              onClick={saveDepositor}
              disabled={saving || paymentStage !== "awaiting_deposit"}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              {paymentStage === "confirmed"
                ? "결제 확정됨"
                : paymentStage === "verifying"
                  ? "입금 보고 접수됨"
                  : paymentStage === "cancelled"
                    ? "취소된 예약"
                    : "입금 완료 보고"}
            </Button>
            {/* 보조 액션: 단계별로 적절한 다음 행동 안내 */}
            <div className="grid sm:grid-cols-2 gap-2">
              {(paymentStage === "verifying" || paymentStage === "confirmed") && (
                <>
                  {paymentStage === "confirmed" && booking?.id && (
                    <ConsultRoomLink
                      bookingId={booking.id}
                      archived={booking.status === "completed"}
                    />
                  )}
                  {paymentStage === "confirmed" && booking?.id && (
                    <Button variant="gold" size="lg" asChild>
                      <Link to="/consultation/$bookingId" params={{ bookingId: booking.id }}>
                        상담 진행 화면 열기
                      </Link>
                    </Button>
                  )}
                  <Button variant="outlineGold" size="lg" asChild>
                    <Link to="/mypage">마이페이지에서 예약 보기</Link>
                  </Button>
                </>
              )}
              {paymentStage === "cancelled" && (
                <>
                  <Button variant="hero" size="lg" asChild>
                    <Link
                      to="/consult"
                      search={
                        booking.tarotist_id
                          ? parseConsultSearch({
                              tarotistId: booking.tarotist_id,
                              // 취소된 예약의 일정(날짜·시간)을 그대로 가져가
                              // 사용자가 같은 슬롯을 한 번 더 클릭할 필요가 없게 한다.
                              ...(booking.booking_date ? { date: booking.booking_date } : {}),
                              ...(booking.booking_time
                                ? { time: booking.booking_time.slice(0, 5) }
                                : {}),
                              partySize: booking.party_size,
                            })
                          : {}
                      }
                    >
                      새로 예약하기
                    </Link>
                  </Button>
                  <Button variant="outlineGold" size="lg" asChild>
                    <Link to="/mypage">마이페이지로 가기</Link>
                  </Button>
                </>
              )}
              {(paymentStage === "awaiting_deposit" || paymentStage === "confirmed") &&
                booking.status !== "completed" &&
                (() => {
                  const canCancel = withinCancellationWindow(booking);
                  return canCancel ? (
                    <CancelActionButton
                      variant="outline"
                      size="lg"
                      disabled={cancel.cancelling}
                      className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:border-destructive/70"
                      loading={cancel.cancelling}
                      onClick={() => {
                        if (!booking) return;
                        cancel.openCancelModal(booking);
                      }}
                    >
                      <XCircle className="h-4 w-4" />
                      예약 취소
                    </CancelActionButton>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-sm text-destructive px-3 py-2.5 rounded-lg border border-destructive/30 bg-destructive/10">
                      <AlertCircle className="h-4 w-4" />
                      상담 24시간 이내 — 취소 불가
                    </span>
                  );
                })()}
            </div>
            <p className="text-xs text-muted-foreground text-center flex items-center gap-1.5 justify-center">
              <Sparkles className="h-3 w-3 text-gold" />
              {paymentStage === "cancelled"
                ? "이 예약은 취소되었습니다. 새 예약을 진행해 주세요."
                : "운영자가 실제 입금을 확인한 뒤 예약이 확정됩니다."}
            </p>
          </div>
        </section>
      </main>

      <CancelBookingModal cancel={cancel} open={!!cancel.cancelTarget} />

      <SiteFooter />
    </div>
  );
}
