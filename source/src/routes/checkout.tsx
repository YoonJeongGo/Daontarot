import {
  acceptReport,
  reportDeadline,
  canReportDeposit,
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
  UserRound,
  Pencil,
  CalendarIcon,
  AlertCircle,
} from "lucide-react";
import { format } from "date-fns";
import { Calendar as CalendarPicker } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { useServerFn } from "@tanstack/react-start";
import { saveProfileFn } from "@/lib/profile.functions";
import { reportPaymentFn } from "@/lib/report-payment.functions";
import { useCancelBooking } from "@/hooks/use-cancel-booking";
import {
  applyDateAvailability,
  dateBusinessWindows,
  isPastBookingSlot,
  kstCalendarDay,
  kstParts,
} from "@/lib/booking-slots";
import { useDateScheduleRules } from "@/lib/use-date-schedule-rules";
import { bookingClient } from "@/lib/booking-contracts";
import { validateProfileName, validateProfilePhone } from "@/lib/profile-validation";
import { mergeBusinessHoursForDate, type RawAvailability } from "@/lib/merge-business-hours";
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

type Booking = {
  payment_environment?: "live" | "simulation" | "provider_test";
  payment_due_at?: string | null;
  payment_route?: string;
  confirmation_basis?: string;
  id: string;
  is_instant?: boolean;
  booking_date: string;
  booking_time: string;
  price: number;
  duration_min: number;
  party_size: number;
  status: string;
  depositor_name: string | null;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  payment_status?: string;
  deposit_note: string | null;
  paid_at: string | null;
  tarotist_id: string | null;
  refund_amount?: number | null;
  refund_policy_applied?: string | null;
  cancelled_at?: string | null;
  tarotists: { name: string; title: string } | null;
};

function getHoursUntilStart(b: Pick<Booking, "booking_date" | "booking_time">) {
  const t = b.booking_time.length >= 8 ? b.booking_time.slice(0, 8) : `${b.booking_time}:00`;
  const startMs = Date.parse(`${b.booking_date}T${t}+09:00`);
  return (startMs - Date.now()) / (60 * 60 * 1000);
}

type PaymentSettings = {
  bank_name: string;
  account_number: string;
  account_holder: string;
  toss_link: string | null;
  instructions: string | null;
};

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
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!booking || !canReportDeposit(booking)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [booking]);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [depositor, setDepositor] = useState("");
  const [memo, setMemo] = useState("");
  const [saving, setSaving] = useState(false);
  const [showQR, setShowQR] = useState<null | "toss" | "kakao">(null);

  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const callSaveProfile = useServerFn(saveProfileFn);
  const callReportPayment = useServerFn(reportPaymentFn);

  // ------- 상담 일정 변경 (인라인 편집) -------
  // 입금 보고 전(awaiting_deposit) 단계에서만 노출됩니다.
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [editDate, setEditDate] = useState<Date | undefined>(undefined);
  const [editTime, setEditTime] = useState<string | null>(null);
  const [editBookedTimes, setEditBookedTimes] = useState<string[]>([]);
  const [editLoadingSlots, setEditLoadingSlots] = useState(false);
  const [editSlotsError, setEditSlotsError] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // 운영시간 요약 — /consult 와 동일한 머지 로직(@/lib/merge-business-hours)을
  // 사용해 동일한 값을 결제 단계에서도 노출한다.
  const [availability, setAvailability] = useState<
    Array<RawAvailability & { slot_duration_min: number }>
  >([]);

  const editDateKey = editDate ? format(editDate, "yyyy-MM-dd") : booking?.booking_date;
  const dateSchedule = useDateScheduleRules(booking?.tarotist_id, editDateKey);
  const bookingDateSchedule = useDateScheduleRules(booking?.tarotist_id, booking?.booking_date);
  const scheduleSlots =
    editDate && !dateSchedule.loading && !dateSchedule.error
      ? applyDateAvailability(
          availability,
          dateSchedule.rules.filter((rule) => rule.schedule_date === editDateKey),
          editDate.getDay(),
          booking?.duration_min ?? 30,
        )
      : [];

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
      const [bRes, sRes] = await Promise.all([
        supabase
          .from("bookings")
          .select(
            "id, is_instant, payment_due_at, booking_date, booking_time, price, duration_min, party_size, status, depositor_name, deposit_note, paid_at, payment_status, deposit_reported_at, deposit_flagged_at, tarotist_id, refund_amount, refund_policy_applied, cancelled_at, payment_environment, payment_route, confirmation_basis, tarotists ( name, title )",
          )
          .eq("id", bookingId)
          .eq("user_id", userId)
          .maybeSingle(),
        supabase
          .from("payment_settings")
          .select("bank_name, account_number, account_holder, toss_link, instructions")
          .eq("is_active", true)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (!active.current) return;
      if (bRes.data) {
        const row = bRes.data as unknown as Booking;
        setBooking(row);
        setDepositor(row.depositor_name ?? "");
        setMemo(row.deposit_note ?? "");
      }
      if (sRes.data) setSettings(sRes.data as PaymentSettings);
      setLoading(false);
    };
    load();
  }, [userId, bookingId]);

  // 예약된 상담사의 운영시간 블록을 불러와 /consult 와 동일한 요약을 보여준다.
  useEffect(() => {
    const tarotistId = booking?.tarotist_id;
    if (!tarotistId) {
      setAvailability([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("tarotist_availability")
        .select("day_of_week, start_time, end_time, slot_duration_min")
        .eq("tarotist_id", tarotistId)
        .eq("is_active", true);
      if (cancelled) return;
      setAvailability(data ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [booking?.tarotist_id]);

  // /consult 와 단일 소스(@/lib/merge-business-hours)를 공유 → 동일 입력 ⇒ 동일 출력.
  const mergedBusinessHours = mergeBusinessHoursForDate(
    booking?.booking_date && !bookingDateSchedule.loading && !bookingDateSchedule.error
      ? dateBusinessWindows(
          availability,
          bookingDateSchedule.rules.filter((rule) => rule.schedule_date === booking.booking_date),
          new Date(`${booking.booking_date}T00:00:00Z`).getUTCDay(),
        )
      : [],
    booking?.booking_date ?? null,
  );

  // 사용자 프로필(이름·연락처) 로드 — 결제 단계에서 미입력 시 입력받아 저장합니다.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("display_name, phone")
        .eq("user_id", userId)
        .maybeSingle();
      if (cancelled) return;
      setDisplayName(data?.display_name ?? "");
      setPhone(data?.phone ?? "");
      setProfileLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // 결제-예약 실시간 동기화: 관리자가 입금을 확인하거나(`status: confirmed`)
  // 다른 디바이스에서 입금 보고가 들어오면 즉시 UI에 반영합니다.
  useEffect(() => {
    if (!userId || !bookingId) return;
    let subscribed = true;
    const channel = supabase
      .channel(`booking-${bookingId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "bookings",
          filter: `id=eq.${bookingId}`,
        },
        (payload) => {
          if (!subscribed || !active.current) return;
          const next = payload.new as Partial<Booking> | null;
          if (!next) return;
          setBooking((prev) => (prev ? ({ ...prev, ...next } as Booking) : prev));
          if (next.status === "confirmed" && paidBooking({ ...next, status: next.status })) {
            toast.success("입금이 확인되어 예약이 확정되었습니다.");
          } else if (next.status === "cancelled") {
            toast.error("예약이 취소되었습니다.");
          }
        },
      )
      .subscribe();
    return () => {
      subscribed = false;
      supabase.removeChannel(channel);
    };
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

  // 동일한 검증 규칙을 클라이언트/서버 양쪽에서 공유합니다.
  const validateName = validateProfileName;
  const validatePhone = validateProfilePhone;

  const saveProfile = async () => {
    if (!user) return;
    const trimmedName = displayName.trim();
    const trimmedPhone = phone.trim();
    const nErr = validateName(trimmedName);
    const pErr = validatePhone(trimmedPhone);
    setNameError(nErr);
    setPhoneError(pErr);
    if (nErr || pErr) {
      toast.error(nErr ?? pErr ?? "입력을 확인해주세요");
      return;
    }
    setProfileSaving(true);
    try {
      // 서버에서도 동일한 검증을 거친 뒤 저장합니다.
      await callSaveProfile({
        data: { displayName: trimmedName, phone: trimmedPhone },
      });
    } catch (err) {
      if (!active.current) return;
      setProfileSaving(false);
      const msg = safeActionError(err, "프로필 저장에 실패했어요");
      toast.error(msg);
      return;
    }
    if (!active.current) return;
    setProfileSaving(false);
    toast.success("프로필이 저장되었습니다");
    // 입금자명이 비어있으면 이름을 기본값으로 채워줍니다.
    if (!depositor.trim()) setDepositor(trimmedName);
  };

  const saveDepositor = async () => {
    if (!booking || saving || !canReportDeposit(booking) || !(reportDeadline(booking) > Date.now()))
      return;
    const trimmed = depositor.trim();
    if (trimmed.length < 1 || trimmed.length > 30) {
      toast.error("입금자명을 1~30자로 입력해주세요");
      return;
    }
    const trimmedMemo = memo.trim();
    if (trimmedMemo.length > 500) {
      toast.error("메모는 500자 이내로 입력해주세요");
      return;
    }
    // 입금 보고 직전 이름/연락처를 서버에서 재검증합니다.
    // 서버 검증이 실패하면 bookings 업데이트(입금 보고)는 절대 실행되지 않습니다.
    const trimmedName = displayName.trim();
    const trimmedPhone = phone.trim();
    const nErr = validateName(trimmedName);
    const pErr = validatePhone(trimmedPhone);
    setNameError(nErr);
    setPhoneError(pErr);
    if (nErr || pErr) {
      toast.error(nErr ?? pErr ?? "내 정보를 먼저 저장해주세요");
      return;
    }
    setSaving(true);
    try {
      await callSaveProfile({
        data: { displayName: trimmedName, phone: trimmedPhone },
      });
    } catch (err) {
      if (!active.current) return;
      setSaving(false);
      const msg = safeActionError(err, "내 정보를 확인하지 못했어요. 입력 내용을 확인해 주세요.");
      toast.error(msg);
      return;
    }
    if (!active.current) return;
    let res;
    try {
      // 서버에서 입력 + 프로필을 한 번 더 검증한 뒤 bookings를 갱신합니다.
      res = await callReportPayment({
        data: {
          bookingId: booking.id,
          depositorName: trimmed,
          memo: trimmedMemo || null,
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
    refetchSelect:
      "id, is_instant, payment_due_at, booking_date, booking_time, price, duration_min, party_size, status, depositor_name, deposit_note, paid_at, payment_status, deposit_reported_at, deposit_flagged_at, tarotist_id, refund_amount, refund_policy_applied, cancelled_at, payment_route, confirmation_basis, tarotists ( name, title )",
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

  // 편집 모드를 켤 때 현재 예약값으로 초기화
  const openScheduleEdit = () => {
    if (!booking) return;
    setEditDate(new Date(booking.booking_date + "T00:00:00"));
    setEditTime(booking.booking_time.slice(0, 5));
    setEditingSchedule(true);
  };
  const closeScheduleEdit = () => {
    setEditingSchedule(false);
    setEditBookedTimes([]);
  };

  // 편집 중 선택한 날짜의 예약 슬롯 조회 — 본인 예약은 제외해
  // 사용자가 현재 시간을 그대로 유지할 수도 있도록 합니다.
  useEffect(() => {
    if (!editingSchedule || !booking?.tarotist_id || !editDate) return;
    const dateStr = format(editDate, "yyyy-MM-dd");
    let cancelled = false;
    (async () => {
      setEditLoadingSlots(true);
      setEditSlotsError(false);
      const { data, error } = await bookingClient(supabase)
        .rpc("get_occupied_booking_starts", {
          _tarotist_id: booking.tarotist_id!,
          _booking_date: dateStr,
          _duration_min: booking.duration_min ?? 30,
        })
        .then(
          (result) => result,
          () => ({ data: null, error: { message: "연결 실패" } }),
        );
      if (cancelled) return;
      setEditLoadingSlots(false);
      if (error) {
        setEditBookedTimes([]);
        setEditSlotsError(true);
        return;
      }
      const rows = (data ?? []) as Array<{ booking_time: string }>;
      const taken = rows.map((r) => r.booking_time.slice(0, 5));
      // 본인 예약 슬롯(같은 날짜·시간)은 booked에서 제외
      const ownTime = booking.booking_time.slice(0, 5);
      const filtered =
        dateStr === booking.booking_date ? taken.filter((t) => t !== ownTime) : taken;
      setEditBookedTimes(filtered);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    editingSchedule,
    editDate,
    booking?.tarotist_id,
    booking?.booking_date,
    booking?.booking_time,
    booking?.duration_min,
  ]);

  const saveSchedule = async () => {
    if (!booking || !user || !editDate || !editTime) {
      toast.error("날짜와 시간을 선택해주세요");
      return;
    }
    const newDate = format(editDate, "yyyy-MM-dd");
    const newTime = `${editTime}:00`;
    if (
      newDate === booking.booking_date &&
      newTime.slice(0, 5) === booking.booking_time.slice(0, 5)
    ) {
      toast.error("변경된 내용이 없어요");
      return;
    }
    if (isPastBookingSlot(newDate, editTime)) {
      toast.error("지난 시간으로는 변경할 수 없어요");
      return;
    }
    if (
      editLoadingSlots ||
      dateSchedule.loading ||
      !!dateSchedule.error ||
      editSlotsError ||
      !scheduleSlots.includes(editTime) ||
      editBookedTimes.includes(editTime)
    ) {
      toast.error("선택 가능한 시간을 다시 확인해주세요");
      return;
    }
    setEditSaving(true);
    const { data: saved, error } = await supabase
      .from("bookings")
      .update({ booking_date: newDate, booking_time: newTime })
      .eq("id", booking.id)
      .eq("user_id", user.id)
      .select("id,booking_date,booking_time")
      .maybeSingle()
      .then(
        (result) => result,
        () => ({ data: null, error: { message: "연결 실패" } }),
      );
    if (!active.current) return;
    setEditSaving(false);
    if (error) {
      // 서버(DB 트리거/유니크 인덱스)가 슬롯 중복·과거 시간을 최종 검증한다.
      const msg = error.message ?? "";
      if (msg.includes("no longer available") || msg.includes("bookings_unique_active_slot")) {
        toast.error("방금 다른 분이 예약한 시간이에요. 다른 시간을 선택해주세요.");
      } else if (msg.includes("in the past")) {
        toast.error("지난 시간으로는 변경할 수 없어요");
      } else {
        toast.error("일정 변경에 실패했어요");
      }
      return;
    }
    if (
      !saved ||
      saved.id !== booking.id ||
      saved.booking_date !== newDate ||
      saved.booking_time.slice(0, 5) !== editTime
    ) {
      toast.error("일정 변경 결과를 확인하지 못했어요. 새로고침 후 다시 확인해주세요.");
      return;
    }
    setBooking({ ...booking, booking_date: saved.booking_date, booking_time: saved.booking_time });
    setEditingSchedule(false);
    toast.success("상담 일정이 변경되었습니다.");
  };

  const formatDate = (d: string) => {
    const dt = new Date(d);
    const days = ["일", "월", "화", "수", "목", "금", "토"];
    return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
  };

  // 결제 진행 상태 — 입금 보고, 실제 입금 확인, 취소를 구분해
  // 단계별 안내 배너를 결정합니다.
  const paymentStage: "awaiting_deposit" | "verifying" | "confirmed" | "cancelled" = (() => {
    if (!booking) return "awaiting_deposit";
    if (booking.status === "cancelled" || booking.payment_status === "refunded") return "cancelled";
    if (paidBooking(booking)) return "confirmed";
    return canReportDeposit(booking) ? "awaiting_deposit" : "verifying";
  })();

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

  if (canReportDeposit(booking) && !(reportDeadline(booking) > now)) {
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

          {/* 운영시간 요약 — /consult 와 동일한 머지 로직으로 동일 값을 보장한다. */}
          <div
            data-testid="checkout-business-hours-summary"
            className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
          >
            <span>운영시간:</span>
            {mergedBusinessHours.length === 0 ? (
              <span data-testid="checkout-business-hours-empty">등록된 운영시간이 없습니다</span>
            ) : (
              mergedBusinessHours.map((r) => (
                <span
                  key={`${r.start}-${r.end}`}
                  data-testid={`business-hours-range-${r.start}-${r.end}`}
                  className="px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
                >
                  {r.start}–{r.end}
                </span>
              ))
            )}
          </div>

          {/* 상담 일정 변경 — 입금 보고 전 단계에서만 노출 */}
          {paymentStage === "awaiting_deposit" && (
            <div className="mt-4 pt-4 border-t border-border/50">
              {!editingSchedule ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openScheduleEdit}
                  className="border-gold/30 text-gold hover:bg-gold/10"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  상담 일정 변경
                </Button>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    입금 전이라면 원하시는 시간으로 자유롭게 변경할 수 있어요. 이미 예약된 시간은
                    선택할 수 없습니다.
                  </p>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <Label className="text-xs text-muted-foreground">날짜</Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-full justify-start text-left font-normal",
                              !editDate && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="h-4 w-4" />
                            {editDate ? format(editDate, "yyyy-MM-dd (EEE)") : "날짜 선택"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <CalendarPicker
                            mode="single"
                            selected={editDate}
                            onSelect={(d) => {
                              setEditDate(d);
                              setEditTime(null);
                            }}
                            disabled={(date) => {
                              const today = kstCalendarDay();
                              today.setHours(0, 0, 0, 0);
                              return date < today;
                            }}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">시간</Label>
                      <div className="mt-1.5 grid grid-cols-4 gap-1.5 max-h-44 overflow-y-auto pr-1">
                        {editLoadingSlots || dateSchedule.loading ? (
                          <div className="col-span-4 flex items-center justify-center py-4">
                            <Loader2 className="h-4 w-4 animate-spin text-gold" />
                          </div>
                        ) : dateSchedule.error ? (
                          <p role="alert" className="col-span-4 text-sm text-destructive">
                            {dateSchedule.error}{" "}
                            <button
                              type="button"
                              className="underline"
                              onClick={dateSchedule.retry}
                            >
                              다시 확인
                            </button>
                          </p>
                        ) : editSlotsError ? (
                          <p className="col-span-4 text-sm text-destructive">
                            예약 가능 시간을 불러오지 못했습니다. 잠시 후 다시 열어주세요.
                          </p>
                        ) : scheduleSlots.length === 0 ? (
                          <p className="col-span-4 text-sm text-muted-foreground">
                            이 날짜에는 등록된 예약 가능 시간이 없습니다.
                          </p>
                        ) : (
                          scheduleSlots.map((t) => {
                            const taken =
                              editBookedTimes.includes(t) ||
                              isPastBookingSlot(
                                editDate ? format(editDate, "yyyy-MM-dd") : kstParts().dateKey,
                                t,
                              );
                            const selected = editTime === t;
                            return (
                              <button
                                type="button"
                                key={t}
                                disabled={taken}
                                onClick={() => setEditTime(t)}
                                data-testid={`edit-slot-${t}`}
                                className={cn(
                                  "rounded-md border px-2 py-1.5 text-xs transition-colors",
                                  taken
                                    ? "border-border/40 text-muted-foreground/40 line-through cursor-not-allowed"
                                    : selected
                                      ? "border-gold bg-gold/15 text-gold"
                                      : "border-border hover:border-gold/40 hover:bg-gold/5",
                                )}
                              >
                                {t}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2 justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={closeScheduleEdit}
                      disabled={editSaving}
                    >
                      취소
                    </Button>
                    <Button
                      variant="gold"
                      size="sm"
                      onClick={saveSchedule}
                      disabled={editSaving || !editDate || !editTime}
                    >
                      {editSaving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                      변경 저장
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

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
          <section
            data-testid="checkout-profile-section"
            className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-6 mb-6"
          >
            <h2 className="font-display text-lg font-semibold mb-2 flex items-center gap-2">
              <UserRound className="h-5 w-5 text-gold" />내 정보
            </h2>
            <p className="text-sm text-muted-foreground mb-4">
              예약 확정 안내와 상담 시작 알림을 받으실 이름과 연락처를 입력해주세요. 입력하신 정보는
              다음 예약에도 자동으로 사용됩니다.
            </p>
            <div className="space-y-3">
              <div>
                <Label htmlFor="profile-name">이름</Label>
                <Input
                  id="profile-name"
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (nameError) setNameError(null);
                  }}
                  onBlur={() => setNameError(validateName(displayName))}
                  placeholder="예: 홍길동"
                  maxLength={30}
                  disabled={!profileLoaded}
                  aria-invalid={!!nameError}
                  aria-describedby={nameError ? "profile-name-error" : undefined}
                  className={`mt-1.5 ${nameError ? "border-destructive focus-visible:ring-destructive" : ""}`}
                />
                {nameError && (
                  <p id="profile-name-error" role="alert" className="mt-1 text-xs text-destructive">
                    {nameError}
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="profile-phone">연락처</Label>
                <Input
                  id="profile-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => {
                    // 숫자와 하이픈만 입력 가능하도록 즉시 필터링
                    const filtered = e.target.value.replace(/[^0-9-]/g, "");
                    setPhone(filtered);
                    if (phoneError) setPhoneError(null);
                  }}
                  onBlur={() => setPhoneError(validatePhone(phone))}
                  placeholder="010-1234-5678"
                  maxLength={20}
                  disabled={!profileLoaded}
                  aria-invalid={!!phoneError}
                  aria-describedby={phoneError ? "profile-phone-error" : "profile-phone-hint"}
                  className={`mt-1.5 ${phoneError ? "border-destructive focus-visible:ring-destructive" : ""}`}
                />
                {phoneError ? (
                  <p
                    id="profile-phone-error"
                    role="alert"
                    className="mt-1 text-xs text-destructive"
                  >
                    {phoneError}
                  </p>
                ) : (
                  <p id="profile-phone-hint" className="mt-1 text-xs text-muted-foreground">
                    숫자와 하이픈(-)만 입력할 수 있어요
                  </p>
                )}
              </div>
              <Button
                variant="outlineGold"
                className="w-full"
                onClick={saveProfile}
                disabled={profileSaving || !profileLoaded}
              >
                {profileSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                내 정보 저장
              </Button>
            </div>
          </section>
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
                  const hours = booking ? getHoursUntilStart(booking) : Infinity;
                  const canCancel = hours >= 24;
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
