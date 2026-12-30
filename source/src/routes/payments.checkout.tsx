import {
  acceptReport,
  reportDeadline,
  canReportDeposit,
  depositReview,
  refundLabel,
  paidBooking,
} from "@/lib/deposit-review";
import { DepositReviewNotice, VerificationDeadline } from "@/components/deposit-review-notice";
import { useDepositRefresh } from "@/hooks/use-deposit-refresh";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Building2, CheckCircle2, Copy, Loader2 } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { supabase } from "@/integrations/supabase/client";
import { reportPaymentFn } from "@/lib/report-payment.functions";

/** 계좌이체 안내 + 입금 보고 화면. */
export const Route = createFileRoute("/payments/checkout")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>) => ({
    bookingId: typeof search["bookingId"] === "string" ? search["bookingId"] : "",
  }),
  component: () => <PaymentCheckoutPage />,
  head: () => ({
    meta: [
      { title: "예약 결제 안내 — 계좌이체 | 다온신타로" },
      {
        name: "description",
        content: "예약한 타로 상담 금액을 안내된 계좌로 이체하고 입금 보고를 남기세요.",
      },
      { property: "og:title", content: "예약 결제 안내 — 계좌이체" },
      {
        property: "og:description",
        content: "타로 상담 예약 금액을 계좌이체로 보내고 입금 사실을 알릴 수 있습니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

type PaymentSettings = {
  bank_name: string;
  account_number: string;
  account_holder: string;
  instructions: string | null;
  toss_link: string | null;
};

type BookingSummary = {
  is_instant?: boolean;
  payment_due_at?: string | null;
  id: string;
  price: number;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  payment_status: string;
  refund_amount?: number | null;
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  status: string;
  depositor_name: string | null;
  deposit_note?: string | null;
  paid_at: string | null;
};

const STEPS = ["입금 보고", "운영자 확인", "예약 확정"] as const;

export function PaymentCheckoutPage() {
  const { user } = useAuth();
  const { bookingId } = useSearch({ from: "/payments/checkout" });
  return <PaymentCheckoutContent key={`${user?.id ?? "anonymous"}:${bookingId}`} />;
}
function PaymentCheckoutContent() {
  const { bookingId } = useSearch({ from: "/payments/checkout" });
  const { user, loading: authLoading } = useAuth();
  const report = useServerFn(reportPaymentFn);
  const active = useRef(true);
  const requestInFlight = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [booking, setBooking] = useState<BookingSummary | null>(null);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [depositorName, setDepositorName] = useState("");
  const [memo, setMemo] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const latestRead = useRef(0);
  useDepositRefresh(user?.id, booking, setBooking);

  const loadBooking = async () => {
    const request = ++latestRead.current;
    const { data: b, error: bErr } = await supabase
      .from("bookings")
      .select(
        "id, is_instant, payment_due_at, price, booking_date, booking_time, party_size, duration_min, payment_status, status, depositor_name, deposit_note, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, refund_amount",
      )
      .eq("id", bookingId)
      .eq("user_id", user?.id ?? "")
      .filter("payment_environment", "eq", "live")
      .maybeSingle();
    if (bErr) throw new Error(`예약 조회 실패: ${bErr.message}`);
    if (!b) throw new Error("예약을 찾을 수 없어요"); // RLS로 본인 예약만 조회됨
    if (active.current && latestRead.current === request) {
      setBooking((prev) =>
        prev && !canReportDeposit(prev) && canReportDeposit(b) ? prev : (b as BookingSummary),
      );
    }
    return b as BookingSummary;
  };

  useEffect(() => {
    if (!user || !bookingId || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      try {
        const [b, { data: s, error: sErr }, { data: p }] = await Promise.all([
          loadBooking(),
          supabase
            .from("payment_settings")
            .select("bank_name, account_number, account_holder, instructions, toss_link")
            .eq("is_active", true)
            .maybeSingle(),
          supabase.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle(),
        ]);
        if (!active.current) return;
        if (sErr) throw new Error(`계좌 정보 조회 실패: ${sErr.message}`);
        setSettings((s as PaymentSettings | null) ?? null);
        setMemo(b.deposit_note ?? "");
        setDepositorName(b.depositor_name ?? p?.display_name ?? "");
      } catch (e) {
        if (!active.current) return;
        setError(e instanceof Error ? e.message : "결제 안내를 열지 못했어요");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, bookingId]);

  // 관리자가 다른 화면에서 입금을 확인/취소하면 즉시 반영
  useEffect(() => {
    if (!user || !bookingId) return;
    const ch = supabase
      .channel(`deposit-report-${bookingId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "bookings", filter: `id=eq.${bookingId}` },
        () => void loadBooking().catch(() => {}),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, bookingId]);

  const submit = async () => {
    if (
      !booking ||
      !canReportDeposit(booking) ||
      !(reportDeadline(booking) > Date.now()) ||
      requestInFlight.current
    )
      return;
    requestInFlight.current = true;
    setSubmitting(true);
    setReportError(null);
    try {
      const res = await report({
        data: { bookingId: booking.id, depositorName, memo: memo || null },
      });
      if (!active.current) return;
      ++latestRead.current;
      setBooking((prev) => acceptReport(prev, res));
      toast.success(
        res.paidAt
          ? "실제 입금이 확인된 예약이에요."
          : "입금 보고가 접수됐어요. 다시 이체하지 마세요.",
      );
    } catch (e) {
      if (!active.current) return;
      const message = e instanceof Error ? e.message : "입금 보고를 저장하지 못했어요";
      setReportError(message + " 이미 이체했다면 추가 이체 없이 예약 상태를 확인해 주세요.");
      void loadBooking().catch(() => {});
      toast.error(message);
    } finally {
      requestInFlight.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  const copyAccount = async () => {
    if (!settings) return;
    try {
      await navigator.clipboard.writeText(settings.account_number.replace(/[^0-9]/g, ""));
      if (!active.current) return;
      toast.success("계좌번호를 복사했어요");
    } catch {
      if (!active.current) return;
      toast.error("복사하지 못했어요. 직접 입력해주세요.");
    }
  };

  const [now, setNow] = useState(Date.now);
  const awaiting = !!booking && canReportDeposit(booking);
  const review = booking && depositReview(booking);
  const verifyBy =
    review && booking?.is_instant
      ? booking.booking_date + "T" + booking.booking_time + "+09:00"
      : null;
  useEffect(() => {
    if (!awaiting && !(booking?.is_instant && review)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [booking?.is_instant, awaiting, review]);
  const overdue = booking && awaiting && !(reportDeadline(booking) > now);
  const isPaid = !!booking && paidBooking(booking);
  const isCancelled = booking?.status === "cancelled";
  const isRefunded = booking?.payment_status === "refunded";
  const step = isPaid ? 2 : review ? 1 : 0;

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-2xl px-4 py-10" data-testid="payment-checkout">
        <h1 className="text-2xl font-semibold">입금 안내 · 입금 보고</h1>

        {!user && !authLoading && (
          <p className="mt-4 text-sm text-muted-foreground">
            로그인 후 입금 보고를 할 수 있어요.{" "}
            <Link to="/login" className="underline">
              로그인하기
            </Link>
          </p>
        )}

        {!bookingId && user && (
          <p className="mt-4 text-sm text-muted-foreground">
            입금할 예약을{" "}
            <Link to="/mypage" className="underline">
              마이페이지
            </Link>
            에서 먼저 선택해주세요.
          </p>
        )}

        {error && (
          <Card className="mt-6">
            <CardContent className="pt-6 text-sm text-destructive">{error}</CardContent>
          </Card>
        )}

        {user && bookingId && !error && !booking && (
          <p className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> 결제 정보를 준비하는 중…
          </p>
        )}

        {user && booking && (
          <>
            {!isCancelled && !isRefunded && (
              <ol className="mt-6 grid grid-cols-3 gap-2" aria-label="입금 진행 단계">
                {STEPS.map((label, i) => {
                  const done = i < step || (i === step && isPaid);
                  const current = i === step && !isPaid;
                  return (
                    <li
                      key={label}
                      aria-current={current ? "step" : undefined}
                      className={`flex items-center gap-1.5 rounded-md border px-2 py-2 text-xs ${
                        done
                          ? "border-primary bg-primary/10 text-primary"
                          : current
                            ? "border-primary text-foreground"
                            : "text-muted-foreground"
                      }`}
                    >
                      {done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <span className="w-3.5 text-center font-semibold">{i + 1}</span>
                      )}
                      {label}
                    </li>
                  );
                })}
              </ol>
            )}

            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-base">
                  {booking.is_instant
                    ? "실시간 상담"
                    : "타로 상담 " +
                      booking.booking_date +
                      " " +
                      String(booking.booking_time).slice(0, 5)}{" "}
                  ({booking.party_size}명 · {booking.duration_min}분) ·{" "}
                  {booking.price.toLocaleString()}원
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {overdue ? (
                  <div role="alert">
                    입금 보고 기한이 지났어요. 추가 이체를 멈추고 이미 입금했다면{" "}
                    <Link className="underline" to="/support">
                      고객센터
                    </Link>
                    에 문의해 주세요.
                  </div>
                ) : isCancelled || isRefunded ? (
                  <div className="space-y-2 text-sm" data-testid="deposit-closed">
                    <p>
                      {refundLabel(booking)
                        ? `${refundLabel(booking)} · ${(booking.refund_amount ?? 0).toLocaleString("ko-KR")}원`
                        : "취소된 예약이라 입금 보고를 할 수 없어요."}
                    </p>
                    {!isRefunded && booking.deposit_reported_at && !booking.paid_at && (
                      <DepositReviewNotice cancelled flagged={!!booking.deposit_flagged_at} />
                    )}
                    <Link className="underline" to="/booking/$bookingId" params={{ bookingId }}>
                      예약 상세 보기
                    </Link>
                  </div>
                ) : review ? (
                  <div className="space-y-2" data-testid="deposit-pending">
                    <h2 className="font-semibold">{review}</h2>
                    {verifyBy && <VerificationDeadline now={now} verifyBy={verifyBy} />}
                    <DepositReviewNotice
                      flagged={!!booking.deposit_flagged_at}
                      expired={!!verifyBy && now >= Date.parse(verifyBy)}
                    />
                    <Button variant="outline" asChild>
                      <Link to="/mypage">내 예약 보기</Link>
                    </Button>
                  </div>
                ) : isPaid ? (
                  <div className="space-y-2" data-testid="deposit-confirmed">
                    <p className="flex items-center gap-2 text-sm font-medium text-primary">
                      <CheckCircle2 className="h-4 w-4" /> 입금이 확인되어 예약이 확정되었어요.
                    </p>
                    <p className="text-xs text-muted-foreground">
                      입금자명 {booking.depositor_name ?? "-"}
                      {booking.paid_at && ` · ${new Date(booking.paid_at).toLocaleString("ko-KR")}`}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <ConsultRoomLink
                        bookingId={booking.id}
                        archived={booking.status === "completed"}
                      />
                      <Button asChild variant="outline" size="sm">
                        <Link to="/booking/$bookingId" params={{ bookingId: booking.id }}>
                          예약 상세 보기
                        </Link>
                      </Button>
                      <Button asChild variant="outline" size="sm">
                        <Link to="/mypage">마이페이지</Link>
                      </Button>
                    </div>
                  </div>
                ) : !awaiting ? (
                  <p role="alert">
                    예약 상태를 확인하지 못했어요. 추가 이체 없이{" "}
                    <Link className="underline" to="/support">
                      고객센터
                    </Link>
                    에 문의해 주세요.
                  </p>
                ) : (
                  <>
                    {booking.is_instant && booking.payment_due_at ? (
                      <div className="space-y-2 rounded-xl border border-gold/40 p-3 text-sm">
                        <p className="font-medium">
                          입금 보고 마감까지{" "}
                          {Math.max(0, Math.ceil((reportDeadline(booking) - now) / 1000))}초
                        </p>
                        <p>
                          입금 후 기한 안에 아래 보고를 마쳐 주세요. 마감이 임박했다면 새로 이체하지
                          마세요.
                        </p>
                        <Link to="/instant" className="underline">
                          신청 상태 확인 · 미입금 취소
                        </Link>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        저장된 본인 연락처로 입금 보고를 진행합니다. 이름·연락처 확인이나 일정
                        변경은{" "}
                        <Link
                          to="/checkout"
                          search={{ bookingId: booking.id }}
                          className="underline"
                        >
                          예약 입금 안내
                        </Link>
                        에서 할 수 있습니다.
                      </p>
                    )}
                    {settings ? (
                      <div className="rounded-md border bg-muted/40 p-4 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <p className="flex items-center gap-2 font-medium">
                            <Building2 className="h-4 w-4" />
                            {settings.bank_name} {settings.account_number}
                          </p>
                          <Button variant="ghost" size="sm" onClick={() => void copyAccount()}>
                            <Copy className="h-3.5 w-3.5" /> 복사
                          </Button>
                        </div>
                        <p className="mt-1">예금주: {settings.account_holder}</p>
                        {settings.instructions && (
                          <p className="mt-2 text-muted-foreground">{settings.instructions}</p>
                        )}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        입금 계좌 정보가 아직 등록되지 않았어요.
                      </p>
                    )}

                    <div className="space-y-3 pt-2">
                      <div className="space-y-1">
                        <Label htmlFor="depositor-name">입금자명</Label>
                        <Input
                          id="depositor-name"
                          value={depositorName}
                          onChange={(e) => setDepositorName(e.target.value)}
                          placeholder="실제 입금한 이름"
                          maxLength={30}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="depositor-memo">입금 메모 (선택)</Label>
                        <Textarea
                          id="depositor-memo"
                          value={memo}
                          onChange={(e) => setMemo(e.target.value)}
                          placeholder="관리자에게 전달할 내용"
                          maxLength={500}
                        />
                      </div>
                      {reportError && (
                        <p className="text-sm text-destructive" role="alert">
                          {reportError}{" "}
                          <Link to="/mypage" className="underline">
                            마이페이지에서 연락처 저장하기
                          </Link>
                        </p>
                      )}
                      <Button
                        className="w-full"
                        disabled={
                          submitting ||
                          depositorName.trim().length === 0 ||
                          (!!booking.is_instant && !settings)
                        }
                        onClick={() => void submit()}
                        data-testid="deposit-report-button"
                      >
                        {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {booking.price.toLocaleString()}원 입금 완료했어요
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <p className="mt-4 text-xs text-muted-foreground">
              운영자가 실제 입금 내역을 확인하면 예약이 확정됩니다. 이미 이체했다면 다시 보내지
              마세요.
            </p>
          </>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
