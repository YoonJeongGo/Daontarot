import { ConsultRoomLink } from "@/components/consult-room-link";
import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { toast } from "sonner";
import { bookingDetailHref, bookingDetailOrigin } from "@/lib/booking-detail-origin";
import {
  historyEnvironmentLabels,
  paymentEvidenceLabel,
  type PaymentHistoryItem,
} from "@/lib/payment-history";
import {
  PAYMENT_STATUS_LABEL,
  PAYMENT_STATUS_VARIANT,
  toPaymentStatus,
} from "@/lib/payment-status";

/** 예약 상세 화면 — 예약자 정보, 상담일·시간, 결제 상태, 영수증 링크를 보여준다. */

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "예약확정",
  completed: "상담완료",
  cancelled: "취소됨",
};

type BookingDetail = {
  is_instant?: boolean;
  id: string;
  user_id: string;
  booking_date: string;
  booking_time: string;
  duration_min: number;
  party_size: number;
  price: number;
  status: string;
  memo: string | null;
  paid_at: string | null;
  depositor_name: string | null;
  payment_method: string;
  payment_status: string;
  payment_environment: PaymentHistoryItem["payment_environment"];
  confirmation_basis: PaymentHistoryItem["confirmation_basis"];
  payment_method_detail: string | null;
  payment_receipt_url: string | null;
  refund_amount: number | null;
  refunded_at: string | null;
  payment_due_at: string | null;
  created_at: string;
  tarotist_id: string;
  contact_phone: string | null;
};

export const Route = createFileRoute("/booking/$bookingId")({
  ssr: false,
  validateSearch: bookingDetailOrigin,
  component: BookingDetailPage,
  head: () => ({
    meta: [
      { title: "예약 상세 — 상담일·결제 상태·영수증 | 다온신타로" },
      {
        name: "description",
        content:
          "예약자 정보와 상담 날짜·시간, 결제 상태, 영수증 링크를 한 화면에서 확인할 수 있는 예약 상세 화면입니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "예약 상세 — 상담일·결제 상태·영수증" },
      {
        property: "og:description",
        content: "예약한 상담의 일정과 결제 상태, 영수증을 확인하세요.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b py-3 last:border-b-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-sm font-medium">{children}</span>
    </div>
  );
}

function BookingDetailPage() {
  const { bookingId } = useParams({ from: "/booking/$bookingId" });
  const { user, loading } = useAuth();
  if (loading)
    return (
      <>
        <SiteHeader />
        <main className="container mx-auto px-4 py-10">
          <p role="status">로그인 상태 확인 중입니다.</p>
        </main>
        <SiteFooter />
      </>
    );
  return <BookingDetailForAccount key={`${user?.id ?? "guest"}:${bookingId}`} />;
}

function BookingDetailForAccount() {
  const { bookingId } = useParams({ from: "/booking/$bookingId" });
  const origin = Route.useSearch();
  const { historyReturn, bookingListReturn, inquiryRoom } = origin;
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  const { isAdmin } = useAdminAccess();
  const [confirming, setConfirming] = useState(false);
  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [tarotistName, setTarotistName] = useState<string | null>(null);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [profilePhone, setProfilePhone] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const request = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      request.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    if (!userId) return;
    const serial = ++request.current;
    setLoading(true);
    setBooking(null);
    setTarotistName(null);
    setProfileName(null);
    setProfilePhone(null);
    setError(null);
    try {
      const { data: rawData, error: err } = await supabase
        .from("bookings")
        .select(
          "id, is_instant, user_id, booking_date, booking_time, duration_min, party_size, price, status, memo, paid_at, depositor_name, payment_method, payment_status, payment_environment, confirmation_basis, payment_method_detail, payment_receipt_url, refund_amount, refunded_at, payment_due_at, created_at, tarotist_id, contact_phone",
        )
        .eq("id", bookingId)
        .maybeSingle();
      // The generated schema predates these existing payment-evidence columns.
      const data = rawData as unknown as BookingDetail | null;
      if (!active.current || serial !== request.current) return;
      if (err) setError("예약 정보를 불러오지 못했어요.");
      else if (!data || data.id !== bookingId) setError("예약을 찾을 수 없어요.");
      else {
        setBooking(data);
        setError(null);
        const [{ data: t }, { data: p }] = await Promise.all([
          supabase.from("tarotists").select("name").eq("id", data.tarotist_id).maybeSingle(),
          supabase
            .from("profiles")
            .select("display_name, nickname, phone")
            .eq("user_id", data.user_id)
            .maybeSingle(),
        ]);
        if (!active.current || serial !== request.current) return;
        setTarotistName(t?.name ?? null);
        setProfileName(p?.display_name ?? p?.nickname ?? null);
        setProfilePhone(p?.phone ?? null);
      }
      setLoading(false);
    } catch {
      if (active.current && serial === request.current) {
        setBooking(null);
        setError("예약 정보를 불러오지 못했어요.");
        setLoading(false);
      }
    }
  }, [bookingId, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 관리자가 입금을 확인해 결제 완료로 전환한다. */
  const confirmDeposit = useCallback(async () => {
    if (!booking || confirming) return;
    setConfirming(true);
    const { error: rpcError } = await supabase.rpc("set_booking_payment_status", {
      _booking_id: booking.id,
      _status: "paid",
      _refund_amount: undefined,
      _note: "관리자 입금 확인",
    });
    if (!active.current) return;
    setConfirming(false);
    if (rpcError) {
      toast.error("입금 확인 처리에 실패했어요. 권한을 확인해 주세요.");
      return;
    }
    toast.success("결제 완료로 변경했어요.");
    await load();
  }, [booking, confirming, load]);

  const ps = booking ? toPaymentStatus(booking.payment_status) : "unpaid";
  const dueAt = booking?.payment_due_at ? new Date(booking.payment_due_at) : null;
  const overdue = !!dueAt && dueAt.getTime() < Date.now();

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-2xl px-4 py-10" data-testid="booking-detail">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold">예약 상세</h1>
          <Button variant="outline" size="sm" asChild>
            {historyReturn ? (
              <a href={historyReturn}>결제내역으로</a>
            ) : bookingListReturn ? (
              <a href={bookingListReturn}>담당 예약 내역으로</a>
            ) : inquiryRoom ? (
              <Link to="/messages/$roomId" params={{ roomId: inquiryRoom }}>
                문의방으로 돌아가기
              </Link>
            ) : (
              <Link to="/reserve">예약 목록</Link>
            )}
          </Button>
        </div>

        {!user && !authLoading && (
          <p className="text-sm text-muted-foreground">
            로그인하면 예약 상세를 볼 수 있어요.{" "}
            <Link
              to="/login"
              search={{
                redirectTo: bookingDetailHref(bookingId, origin),
              }}
              className="underline"
            >
              로그인하기
            </Link>
          </p>
        )}

        {user && loading && (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        )}

        {user && !loading && error && (
          <Card>
            <CardContent className="pt-6 text-sm text-destructive">{error}</CardContent>
          </Card>
        )}

        {user && !loading && booking && (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {booking.booking_date}{" "}
                  {booking.is_instant ? "실시간 상담" : booking.booking_time.slice(0, 5)}
                  <Badge variant={booking.status === "cancelled" ? "outline" : "secondary"}>
                    {STATUS_LABEL[booking.status] ?? booking.status}
                  </Badge>
                  <Badge variant={PAYMENT_STATUS_VARIANT[ps]} data-testid="detail-payment-status">
                    {PAYMENT_STATUS_LABEL[ps]}
                  </Badge>
                  <Badge variant="outline">{paymentEvidenceLabel(booking)}</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <Row label="상담 선생님">{tarotistName ?? "-"}</Row>
                {booking.is_instant &&
                  booking.status === "pending_payment" &&
                  user.id === booking.user_id && (
                    <Button variant="gold" asChild>
                      <Link to="/instant">실시간 입금 안내 · 취소</Link>
                    </Button>
                  )}
                <Row label="상담 방식">{booking.is_instant ? "실시간 상담" : "예약 상담"}</Row>
                <Row label="상담 시간">{booking.duration_min}분</Row>
                <Row label="인원">{booking.party_size}명</Row>
                <Row label="예약 금액">{booking.price.toLocaleString()}원</Row>
                {booking.memo && <Row label="요청 사항">{booking.memo}</Row>}
                {(booking.status === "confirmed" || booking.status === "completed") &&
                  booking.payment_environment === "live" && (
                    <div className="flex flex-wrap gap-2">
                      <ConsultRoomLink
                        bookingId={booking.id}
                        archived={booking.status === "completed"}
                      />
                      <Button variant="outline" asChild>
                        <Link to="/consultation/$bookingId" params={{ bookingId: booking.id }}>
                          상담 기록
                        </Link>
                      </Button>
                    </div>
                  )}
                {booking.status === "completed" &&
                  booking.user_id === userId &&
                  booking.tarotist_id && (
                    <Button variant="outline" className="mt-3" asChild>
                      <Link to="/consult" search={{ tarotistId: booking.tarotist_id }}>
                        같은 선생님에게 다시 예약
                      </Link>
                    </Button>
                  )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">예약자 정보</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <Row label="이름">{profileName ?? "-"}</Row>
                <Row label="연락처">
                  <span data-testid="detail-contact-phone">
                    {booking.contact_phone ?? profilePhone ?? "-"}
                  </span>
                </Row>
                <Row label="입금자명">{booking.depositor_name ?? "-"}</Row>
                <Row label="예약 접수일">
                  {new Date(booking.created_at).toLocaleString("ko-KR")}
                </Row>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">결제 정보</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <Row label="결제 상태">{PAYMENT_STATUS_LABEL[ps]}</Row>
                <Row label="기록 구분">
                  {historyEnvironmentLabels[booking.payment_environment] ?? "구분 미확인"}
                </Row>
                <Row label="확인 근거">{paymentEvidenceLabel(booking)}</Row>
                <Row label="결제 수단">
                  {booking.payment_method_detail ??
                    (booking.payment_method === "bank_transfer"
                      ? "계좌이체"
                      : booking.payment_method)}
                </Row>
                {ps === "unpaid" && dueAt && (
                  <Row label="입금 기한">
                    <span
                      className={overdue ? "text-destructive" : undefined}
                      data-testid="payment-due-at"
                    >
                      {dueAt.toLocaleString("ko-KR")}
                      {overdue ? " · 기한 지남" : ""}
                    </span>
                  </Row>
                )}
                <Row label="결제 일시">
                  {booking.paid_at ? new Date(booking.paid_at).toLocaleString("ko-KR") : "-"}
                </Row>
                {booking.refunded_at && (
                  <Row label="환불">
                    {(booking.refund_amount ?? 0).toLocaleString()}원 ·{" "}
                    {new Date(booking.refunded_at).toLocaleString("ko-KR")}
                  </Row>
                )}
                <Row label="영수증">
                  {booking.payment_receipt_url ? (
                    <a
                      href={booking.payment_receipt_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                      data-testid="detail-receipt-link"
                    >
                      영수증 보기
                    </a>
                  ) : (
                    "아직 없어요"
                  )}
                </Row>
              </CardContent>
            </Card>

            {ps === "unpaid" && booking.status !== "cancelled" && (
              <>
                <Button asChild className="w-full">
                  <Link to="/payments/checkout" search={{ bookingId: booking.id }}>
                    입금 안내 · 입금 보고하기
                  </Link>
                </Button>
                {isAdmin && (
                  <Button
                    variant="secondary"
                    className="w-full"
                    disabled={confirming}
                    onClick={confirmDeposit}
                    data-testid="admin-confirm-deposit"
                  >
                    {confirming ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> 입금 확인 처리 중…
                      </>
                    ) : (
                      "입금 확인 — 결제 완료로 변경 (관리자)"
                    )}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
